import crypto from 'node:crypto';

export type PrivateRunnerStatus = 'active' | 'revoked';
export type PrivateRunnerJobStatus = 'pending' | 'leased' | 'completed' | 'failed' | 'canceled' | 'expired';
export type PrivateRunnerOperation = 'scan' | 'migration_verification' | 'compatibility_analysis';

export interface PrivateRunner {
  runnerId: string;
  workspaceId: string;
  status: PrivateRunnerStatus;
  capabilities: readonly PrivateRunnerOperation[];
  registryDigest: string;
  registeredAt: string;
}

export interface PrivateRunnerJob {
  jobId: string;
  workspaceId: string;
  repositoryId: string;
  sourceSha: string;
  operation: PrivateRunnerOperation;
  runnerId: string;
  status: PrivateRunnerJobStatus;
  expiresAt: string;
  leaseToken: string | null;
  leaseExpiresAt: string | null;
  resultDigest: string | null;
}

const SHA_PATTERN = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
const DIGEST_PATTERN = /^[a-f0-9]{64}$/;

function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(16).toString('hex')}`;
}

function validScope(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}

function assertNotExpired(expiresAt: string, now: number): void {
  const expiry = Date.parse(expiresAt);
  if (!Number.isFinite(expiry) || expiry <= now) throw new Error('PRIVATE_RUNNER_JOB_EXPIRED');
}

function assertLease(job: PrivateRunnerJob, runnerId: string, leaseToken: string, now: number): void {
  if (job.runnerId !== runnerId || job.status !== 'leased' || !job.leaseToken || job.leaseToken !== leaseToken) throw new Error('PRIVATE_RUNNER_LEASE_INVALID');
  assertNotExpired(job.leaseExpiresAt ?? '', now);
  assertNotExpired(job.expiresAt, now);
}

export function registerPrivateRunner(input: {
  workspaceId: string;
  runnerId: string;
  capabilities: readonly PrivateRunnerOperation[];
  registryDigest: string;
  now?: Date;
}): PrivateRunner {
  if (!validScope(input.workspaceId) || !validScope(input.runnerId) || !input.capabilities.length
    || input.capabilities.some((capability) => !['scan', 'migration_verification', 'compatibility_analysis'].includes(capability))
    || !DIGEST_PATTERN.test(input.registryDigest)) throw new Error('PRIVATE_RUNNER_REGISTRATION_INVALID');
  return {
    runnerId: input.runnerId,
    workspaceId: input.workspaceId,
    status: 'active',
    capabilities: [...new Set(input.capabilities)],
    registryDigest: input.registryDigest,
    registeredAt: (input.now ?? new Date()).toISOString(),
  };
}

export function revokePrivateRunner(runner: PrivateRunner): PrivateRunner {
  return { ...runner, status: 'revoked' };
}

export function createPrivateRunnerJob(input: {
  workspaceId: string;
  repositoryId: string;
  sourceSha: string;
  operation: PrivateRunnerOperation;
  runner: PrivateRunner;
  expiresAt: string;
  now?: Date;
}): PrivateRunnerJob {
  const now = (input.now ?? new Date()).getTime();
  if (!validScope(input.workspaceId) || !validScope(input.repositoryId) || input.workspaceId !== input.runner.workspaceId
    || input.runner.status !== 'active' || !SHA_PATTERN.test(input.sourceSha)
    || !input.runner.capabilities.includes(input.operation)) throw new Error('PRIVATE_RUNNER_JOB_BINDING_INVALID');
  assertNotExpired(input.expiresAt, now);
  return {
    jobId: id('prj'), workspaceId: input.workspaceId, repositoryId: input.repositoryId, sourceSha: input.sourceSha,
    operation: input.operation, runnerId: input.runner.runnerId, status: 'pending', expiresAt: input.expiresAt,
    leaseToken: null, leaseExpiresAt: null, resultDigest: null,
  };
}

export function leasePrivateRunnerJob(job: PrivateRunnerJob, runner: PrivateRunner, leaseMs = 60_000, now = new Date()): PrivateRunnerJob {
  const timestamp = now.getTime();
  if (runner.status !== 'active' || runner.runnerId !== job.runnerId || runner.workspaceId !== job.workspaceId || !runner.capabilities.includes(job.operation)) throw new Error('PRIVATE_RUNNER_NOT_AUTHORIZED');
  if (job.status !== 'pending') throw new Error('PRIVATE_RUNNER_JOB_NOT_PENDING');
  assertNotExpired(job.expiresAt, timestamp);
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 15 * 60_000) throw new Error('PRIVATE_RUNNER_LEASE_INVALID');
  return { ...job, status: 'leased', leaseToken: id('lease'), leaseExpiresAt: new Date(timestamp + leaseMs).toISOString() };
}

export function heartbeatPrivateRunnerJob(job: PrivateRunnerJob, runnerId: string, leaseToken: string, leaseMs = 60_000, now = new Date()): PrivateRunnerJob {
  const timestamp = now.getTime();
  assertLease(job, runnerId, leaseToken, timestamp);
  if (!Number.isSafeInteger(leaseMs) || leaseMs < 1_000 || leaseMs > 15 * 60_000) throw new Error('PRIVATE_RUNNER_LEASE_INVALID');
  const jobExpiry = Date.parse(job.expiresAt);
  const leaseExpiry = Math.min(timestamp + leaseMs, jobExpiry);
  if (leaseExpiry <= timestamp) throw new Error('PRIVATE_RUNNER_JOB_EXPIRED');
  return { ...job, leaseExpiresAt: new Date(leaseExpiry).toISOString() };
}

export function acknowledgePrivateRunnerJob(input: {
  job: PrivateRunnerJob;
  runnerId: string;
  leaseToken: string;
  resultDigest: string;
  now?: Date;
  failed?: boolean;
}): PrivateRunnerJob {
  const now = (input.now ?? new Date()).getTime();
  assertLease(input.job, input.runnerId, input.leaseToken, now);
  if (!DIGEST_PATTERN.test(input.resultDigest)) throw new Error('PRIVATE_RUNNER_RESULT_INVALID');
  return { ...input.job, status: input.failed ? 'failed' : 'completed', leaseToken: null, leaseExpiresAt: null, resultDigest: input.resultDigest };
}

export function cancelPrivateRunnerJob(job: PrivateRunnerJob, workspaceId: string, _now = new Date()): PrivateRunnerJob {
  if (job.workspaceId !== workspaceId) throw new Error('PRIVATE_RUNNER_WORKSPACE_MISMATCH');
  if (job.status === 'completed' || job.status === 'failed') throw new Error('PRIVATE_RUNNER_JOB_TERMINAL');
  return { ...job, status: 'canceled', leaseToken: null, leaseExpiresAt: null };
}

export function expirePrivateRunnerJob(job: PrivateRunnerJob, now = new Date()): PrivateRunnerJob {
  if (job.status !== 'leased' || !job.leaseExpiresAt || Date.parse(job.leaseExpiresAt) > now.getTime()) return job;
  return { ...job, status: 'expired', leaseToken: null, leaseExpiresAt: null };
}

import { describe, expect, it } from 'vitest';
import {
  acknowledgePrivateRunnerJob,
  cancelPrivateRunnerJob,
  createPrivateRunnerJob,
  expirePrivateRunnerJob,
  heartbeatPrivateRunnerJob,
  leasePrivateRunnerJob,
  registerPrivateRunner,
  revokePrivateRunner,
} from '../apps/web/src/lib/server/private-runner.js';

const now = new Date('2026-12-05T00:00:00.000Z');
const runner = registerPrivateRunner({ workspaceId: 'ws-1', runnerId: 'runner-1', capabilities: ['scan', 'migration_verification'], registryDigest: 'a'.repeat(64), now });

describe('private runner contract', () => {
  it('requires a verified registry digest and scoped capability', () => {
    expect(() => registerPrivateRunner({ workspaceId: 'ws-1', runnerId: 'runner-1', capabilities: ['scan'], registryDigest: 'bad', now })).toThrow('PRIVATE_RUNNER_REGISTRATION_INVALID');
    expect(() => createPrivateRunnerJob({ workspaceId: 'ws-2', repositoryId: 'repo-1', sourceSha: 'a'.repeat(40), operation: 'scan', runner, expiresAt: '2026-12-05T00:10:00.000Z', now })).toThrow('PRIVATE_RUNNER_JOB_BINDING_INVALID');
  });

  it('binds jobs to exact source, runner, workspace and operation', () => {
    expect(createPrivateRunnerJob({ workspaceId: 'ws-1', repositoryId: 'repo-1', sourceSha: 'a'.repeat(40), operation: 'scan', runner, expiresAt: '2026-12-05T00:10:00.000Z', now })).toMatchObject({ workspaceId: 'ws-1', repositoryId: 'repo-1', sourceSha: 'a'.repeat(40), runnerId: 'runner-1', status: 'pending' });
  });

  it('supports lease, bounded heartbeat and authenticated result acknowledgement', () => {
    const pending = createPrivateRunnerJob({ workspaceId: 'ws-1', repositoryId: 'repo-1', sourceSha: 'a'.repeat(40), operation: 'scan', runner, expiresAt: '2026-12-05T00:10:00.000Z', now });
    const leased = leasePrivateRunnerJob(pending, runner, 60_000, now);
    const heartbeat = heartbeatPrivateRunnerJob(leased, runner.runnerId, leased.leaseToken!, 60_000, now);
    expect(acknowledgePrivateRunnerJob({ job: heartbeat, runnerId: runner.runnerId, leaseToken: heartbeat.leaseToken!, resultDigest: 'b'.repeat(64), now })).toMatchObject({ status: 'completed', resultDigest: 'b'.repeat(64), leaseToken: null });
  });

  it('rejects forged, cross-tenant and stale acknowledgements', () => {
    const pending = createPrivateRunnerJob({ workspaceId: 'ws-1', repositoryId: 'repo-1', sourceSha: 'a'.repeat(40), operation: 'scan', runner, expiresAt: '2026-12-05T00:10:00.000Z', now });
    const leased = leasePrivateRunnerJob(pending, runner, 60_000, now);
    expect(() => heartbeatPrivateRunnerJob(leased, 'runner-other', leased.leaseToken!, 60_000, now)).toThrow('PRIVATE_RUNNER_LEASE_INVALID');
    expect(() => acknowledgePrivateRunnerJob({ job: leased, runnerId: runner.runnerId, leaseToken: leased.leaseToken!, resultDigest: 'bad', now })).toThrow('PRIVATE_RUNNER_RESULT_INVALID');
    expect(() => heartbeatPrivateRunnerJob(leased, runner.runnerId, leased.leaseToken!, 60_000, new Date('2026-12-05T00:02:00.000Z'))).toThrow('PRIVATE_RUNNER_JOB_EXPIRED');
  });

  it('revokes runners and expires or cancels jobs without executing customer code', () => {
    const revoked = revokePrivateRunner(runner);
    expect(revoked.status).toBe('revoked');
    const pending = createPrivateRunnerJob({ workspaceId: 'ws-1', repositoryId: 'repo-1', sourceSha: 'a'.repeat(40), operation: 'scan', runner, expiresAt: '2026-12-05T00:10:00.000Z', now });
    expect(cancelPrivateRunnerJob(pending, 'ws-1').status).toBe('canceled');
    const leased = leasePrivateRunnerJob(pending, runner, 60_000, now);
    expect(expirePrivateRunnerJob(leased, new Date('2026-12-05T00:01:00.000Z')).status).toBe('expired');
  });
});

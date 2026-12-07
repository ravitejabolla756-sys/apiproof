import type { DatabaseAdapter } from './db/types.js';

export interface VerificationJob {
  id: string;
  migration_id: string;
  workspace_id: string;
  repository_id: string;
  requested_by: string;
  baseline_sha: string;
  attempt_count: number;
  claimOwner: string;
}

export type VerificationDbOperation = <T>(operation: (tx: DatabaseAdapter) => Promise<T>) => Promise<T>;

export interface VerificationLease {
  run: VerificationDbOperation;
  assertActive: () => Promise<void>;
}

export class VerificationLeaseLostError extends Error {
  constructor() {
    super('VERIFICATION_JOB_LEASE_LOST');
    this.name = 'VerificationLeaseLostError';
  }
}

export const activeVerificationClaim = `id = ? AND status = 'processing' AND claimed_by = ?
  AND attempt_count = ? AND migration_id = ? AND workspace_id = ? AND repository_id = ?
  AND requested_by = ? AND baseline_sha = ? AND lease_expires_at > ?`;

export function verificationClaimParams(job: VerificationJob, now: string) {
  return [job.id, job.claimOwner, job.attempt_count, job.migration_id, job.workspace_id,
    job.repository_id, job.requested_by, job.baseline_sha, now];
}

/**
 * Bind each short database operation to the active claim and requester.
 * This check grants no PostgreSQL role privileges or tenant identity.
 */
export function createVerificationLease(db: DatabaseAdapter, job: VerificationJob): VerificationLease {
  const run: VerificationDbOperation = (operation) => db.transaction(async (tx) => {
    const lock = tx.engine === 'postgres' ? ' FOR UPDATE' : '';
    const active = await tx.queryOne(
      `SELECT id FROM migration_verification_jobs WHERE ${activeVerificationClaim}${lock}`,
      verificationClaimParams(job, new Date().toISOString()),
    );
    if (!active) throw new VerificationLeaseLostError();
    const membership = await tx.queryOne(
      `SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ?${tx.engine === 'postgres' ? ' FOR SHARE' : ''}`,
      [job.workspace_id, job.requested_by],
    );
    if (!membership) throw new Error('WORKSPACE_MEMBER_REVOKED');
    return operation(tx);
  });
  return { run, assertActive: () => run(async () => undefined) };
}

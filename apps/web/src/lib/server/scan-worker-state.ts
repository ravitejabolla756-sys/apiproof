import type { DatabaseAdapter } from './db/types.js';
import { logger } from './logger.js';

export const SCAN_WORKER_MAX_ATTEMPTS = 3;
export const RETRYABLE_SCAN_FAILURES: ReadonlySet<string> = new Set(['GITHUB_RATE_LIMIT', 'GITHUB_UNAVAILABLE', 'GITHUB_NETWORK']);

export interface ScanWorkerJobState {
  id: string;
  repository_id: string;
  commit_sha: string;
  attempt_count: number;
  claimed_at: string;
}

// The claim timestamp and attempt distinguish a job from later claims of the
// same scan request. The lease also has to be valid at the time of the write.
const activeClaim = "id = ? AND status = 'processing' AND claimed_at = ? AND attempt_count = ? AND lease_expires_at > ?";

function claimParams(job: ScanWorkerJobState) {
  return [job.id, job.claimed_at, job.attempt_count, new Date().toISOString()];
}

/** Check ownership under the transaction that is about to create or reuse a scan. */
export async function lockScanWorkerJob(tx: DatabaseAdapter, job: ScanWorkerJobState): Promise<boolean> {
  // SQLite claim transactions are serialized by the adapter. PostgreSQL must
  // hold the row lock until the initial scan write commits.
  return Boolean(await tx.queryOne(
    `SELECT id FROM github_scan_requests WHERE ${activeClaim}${tx.engine === 'postgres' ? ' FOR UPDATE' : ''}`,
    claimParams(job),
  ));
}

export async function ensureScanWorkerSchema(db: DatabaseAdapter): Promise<void> {
  const columns: Array<[string, string]> = [
    ['attempt_count', "INTEGER NOT NULL DEFAULT 0"],
    ['claimed_at', 'TEXT'],
    ['lease_expires_at', 'TEXT'],
    ['last_error_category', 'TEXT'],
    ['last_error_message', 'TEXT'],
  ];
  for (const [column, definition] of columns) {
    if (db.engine === 'postgres') {
      await db.execute(`ALTER TABLE github_scan_requests ADD COLUMN IF NOT EXISTS ${column} ${definition}`);
    } else {
      const existing = await db.query<{ name: string }>('PRAGMA table_info(github_scan_requests)');
      if (!existing.some((entry) => entry.name === column)) {
        await db.execute(`ALTER TABLE github_scan_requests ADD COLUMN ${column} ${definition}`);
      }
    }
  }
  await db.execute('CREATE INDEX IF NOT EXISTS idx_scan_requests_claim ON github_scan_requests(status, lease_expires_at, created_at)');
}

export async function completeScanWorkerJob(tx: DatabaseAdapter, job: ScanWorkerJobState): Promise<boolean> {
  const result = await tx.execute(`
    UPDATE github_scan_requests
    SET status = 'completed', claimed_at = NULL, lease_expires_at = NULL,
        last_error_category = NULL, last_error_message = NULL
    WHERE ${activeClaim}
  `, claimParams(job));
  return result.changes === 1;
}

export async function revertScanWorkerJobToPending(db: DatabaseAdapter, job: ScanWorkerJobState): Promise<boolean> {
  const result = await db.execute(`
    UPDATE github_scan_requests
    SET status = 'pending', claimed_at = NULL, lease_expires_at = NULL
    WHERE ${activeClaim}
  `, claimParams(job));
  return result.changes === 1;
}

let sqliteClaimLock: Promise<void> = Promise.resolve();

export async function withSqliteClaimLock<T>(operation: () => Promise<T>): Promise<T> {
  const previous = sqliteClaimLock;
  let release!: () => void;
  sqliteClaimLock = new Promise<void>((resolve) => { release = resolve; });
  await previous;
  try {
    return await operation();
  } finally {
    release();
  }
}

export async function markScanWorkerJobFailed(
  db: DatabaseAdapter,
  job: ScanWorkerJobState,
  category: string,
  errorMessage: string,
  context: { scanId?: string; repositoryFullName?: string; errorCode?: string; durationMs?: number } = {}
): Promise<boolean> {
  const nextStatus = RETRYABLE_SCAN_FAILURES.has(category) && job.attempt_count < SCAN_WORKER_MAX_ATTEMPTS ? 'pending' : 'failed';
  const safeMessage = errorMessage.replace(/[\r\n\t]+/g, ' ').slice(0, 500);
  const updated = await db.transaction(async (tx) => {
    const result = await tx.execute(`
      UPDATE github_scan_requests
      SET status = ?, claimed_at = NULL, lease_expires_at = NULL,
          last_error_category = ?, last_error_message = ?
      WHERE ${activeClaim}
    `, [nextStatus, category, safeMessage, ...claimParams(job)]);
    if (result.changes !== 1) return false;
    if (context.scanId) {
      await tx.execute(`
        UPDATE scans SET status = 'failed', error_message = ?, completed_at = ? WHERE id = ?
      `, [safeMessage, new Date().toISOString(), context.scanId]);
    }
    return true;
  });
  if (!updated) return false;
  logger.error('scan_worker_job_failed', {
    scanRequestId: job.id,
    repositoryId: job.repository_id,
    commitSha: job.commit_sha,
    repositoryFullName: context.repositoryFullName,
    attempt: job.attempt_count,
    finalStatus: nextStatus,
    failureCategory: category,
    errorCode: context.errorCode,
    durationMs: context.durationMs,
  });
  return true;
}

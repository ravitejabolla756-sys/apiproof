import crypto from 'node:crypto';
import type { DatabaseAdapter } from '../db/types.js';
import {
  USAGE_METRIC_KEYS,
  type BillingPeriod,
  type WorkspaceUsageMetric,
} from './usage-metrics.js';

const LEGACY_USAGE_UPSERT = `
  INSERT INTO workspace_usage (id, workspace_id, metric, period_start, period_end, count, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, 1, ?, ?)
  ON CONFLICT (workspace_id, metric, period_start) DO UPDATE SET
    count = workspace_usage.count + 1,
    period_end = excluded.period_end,
    updated_at = excluded.updated_at
`;

export function validateUsageResource(metric: WorkspaceUsageMetric, resourceId: string | undefined): void {
  if (!Object.hasOwn(USAGE_METRIC_KEYS, metric)) throw new Error('INVALID_USAGE_METRIC');
  if (resourceId === undefined) {
    if (metric === 'repositories' || metric === 'scans' || metric === 'draft_prs') return;
    throw new Error('USAGE_RESOURCE_ID_REQUIRED');
  }
  if (typeof resourceId !== 'string' || !resourceId || resourceId !== resourceId.trim() || resourceId.length > 256) {
    throw new Error('INVALID_USAGE_RESOURCE_ID');
  }
}

/**
 * Trusted callers supply stable operation IDs. The active-users metric takes
 * a user ID and counts that user once in each billing period.
 */
export async function writeUsage(
  db: DatabaseAdapter,
  workspaceId: string,
  metric: WorkspaceUsageMetric,
  period: BillingPeriod,
  occurredAt: string,
  resourceId: string | undefined,
): Promise<void> {
  const id = `use_${crypto.randomUUID()}`;
  if (resourceId === undefined) {
    await db.execute(LEGACY_USAGE_UPSERT, [
      id, workspaceId, metric, period.start, period.end, occurredAt, occurredAt,
    ]);
    return;
  }

  const key = crypto.createHash('sha256').update(resourceId).digest('hex');
  const dedupPeriod = metric === 'active_users' ? period.start : '';
  await db.execute(`
    INSERT INTO workspace_usage_events
      (id, workspace_id, metric, idempotency_key, dedup_period, period_start, period_end, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (workspace_id, metric, dedup_period, idempotency_key) DO NOTHING
  `, [id, workspaceId, metric, key, dedupPeriod, period.start, period.end, occurredAt]);
}

export async function readUsageCounts(
  db: DatabaseAdapter,
  workspaceId: string,
  period: BillingPeriod | undefined,
): Promise<Map<string, number>> {
  const repositories = await db.queryOne<{ count: number }>(`
    SELECT COUNT(*) AS count FROM repositories
    WHERE workspace_id = ? AND lifecycle = 'active' AND status != 'deleted'
  `, [workspaceId]);
  const counts = new Map([['repositories', Number(repositories?.count ?? 0)]]);
  if (!period) return counts;

  // Legacy provider periods could be stored with a UTC offset. Compare instants
  // for usage buckets. Scan and PR timestamps are already canonical UTC text.
  const timestamp = (value: string) => db.engine === 'postgres'
    ? `CAST(${value} AS timestamptz)`
    : `julianday(${value})`;
  const rows = await db.query<{ metric: string; total: number }>(`
    SELECT metric, SUM(count) AS total
    FROM workspace_usage
    WHERE workspace_id = ?
      AND ${timestamp('period_start')} >= ${timestamp('?')}
      AND ${timestamp('period_start')} < ${timestamp('?')}
    GROUP BY metric
    UNION ALL
    SELECT 'scans', COUNT(*) FROM scans s
    JOIN repositories r ON r.id = s.repository_id AND r.lifecycle = 'active'
    WHERE r.workspace_id = ? AND s.status = 'completed' AND s.completed_at >= ? AND s.completed_at < ?
    UNION ALL
    SELECT 'draft_prs', COUNT(*) FROM pull_requests pr
    JOIN repositories r ON r.id = pr.repository_id AND r.lifecycle = 'active'
    WHERE r.workspace_id = ? AND pr.created_at >= ? AND pr.created_at < ?
  `, [workspaceId, period.start, period.end, workspaceId, period.start, period.end, workspaceId, period.start, period.end]);

  // Some existing producers are represented both by a domain row and in the
  // metered count. Preserve the larger observation without charging both.
  for (const { metric, total } of rows) counts.set(metric, Math.max(counts.get(metric) ?? 0, Number(total)));
  return counts;
}

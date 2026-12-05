import type { DatabaseAdapter } from '../db/types.js';
import { getDatabase } from '../db/index.js';
import { withPostgresTenantContext } from '../db/postgres-tenant-context.js';
import { validateSafeId } from '../validation.js';

export interface AnalyticsPeriod { from: string; to: string }
export interface AnalyticsTrend { key: string; count: number }
export interface OrganizationAnalytics {
  workspaceId: string;
  period: AnalyticsPeriod;
  evidence: { source: 'persisted_workspace_records'; completeness: 'measured' | 'unavailable' };
  scans: { total: number; completed: number; failed: number };
  findings: { total: number; open: number; resolved: number; bySeverity: Record<string, number> };
  migrations: { proposed: number; verified: number };
  pullRequests: { created: number; merged: number };
  scanDuration: { measured: number; averageMs: number | null; maxMs: number | null; completeness: 'measured' | 'unavailable' };
  providerTrends: AnalyticsTrend[];
  repositoryTrends: Array<AnalyticsTrend & { repositoryId: string; repositoryName: string }>;
  suppression: { suppressed: number; unsuppressed: number; active: number; completeness: 'measured' | 'unavailable' };
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const MAX_PERIOD_MS = 366 * 24 * 60 * 60 * 1000;

export function parseAnalyticsPeriod(fromValue: string | null, toValue: string | null, now = new Date()): AnalyticsPeriod {
  const to = toValue ?? now.toISOString();
  const from = fromValue ?? new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
  if (!ISO_UTC.test(from) || !ISO_UTC.test(to)) throw new Error('ANALYTICS_INVALID_PERIOD');
  const fromTime = Date.parse(from); const toTime = Date.parse(to);
  if (!Number.isFinite(fromTime) || !Number.isFinite(toTime) || fromTime >= toTime || toTime - fromTime > MAX_PERIOD_MS) throw new Error('ANALYTICS_INVALID_PERIOD');
  return { from: new Date(fromTime).toISOString(), to: new Date(toTime).toISOString() };
}

export async function readOrganizationAnalytics(
  workspaceId: string,
  actorUserId: string,
  period: AnalyticsPeriod,
  sessionId?: string,
  db: DatabaseAdapter = getDatabase(),
): Promise<OrganizationAnalytics> {
  if (!validateSafeId(workspaceId).valid || !validateSafeId(actorUserId).valid) throw new Error('ANALYTICS_INVALID_INPUT');
  return withPostgresTenantContext(db, actorUserId, workspaceId, async (tx) => {
    const member = await tx.queryOne<{ role: string }>('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, actorUserId]);
    if (!member) throw new Error('ANALYTICS_NOT_FOUND');
    const [scans, findings, migrations, pullRequests, providerRows, repositoryRows, durationRows] = await Promise.all([
      tx.queryOne<{ total: number; completed: number; failed: number }>(`SELECT COUNT(*) AS total,
        SUM(CASE WHEN s.status = 'completed' THEN 1 ELSE 0 END) AS completed,
        SUM(CASE WHEN s.status = 'failed' THEN 1 ELSE 0 END) AS failed
        FROM scans s JOIN repositories r ON r.id = s.repository_id
        WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.started_at >= ? AND s.started_at < ?`, [workspaceId, period.from, period.to]),
      tx.query<{ severity: string; status: string; count: number }>(`SELECT f.severity, f.status, COUNT(*) AS count
        FROM findings f JOIN repositories r ON r.id = f.repository_id JOIN scans s ON s.id = f.scan_id
        WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed' AND f.created_at >= ? AND f.created_at < ?
        GROUP BY f.severity, f.status`, [workspaceId, period.from, period.to]),
      tx.queryOne<{ proposed: number; verified: number }>(`SELECT COUNT(*) AS proposed,
        SUM(CASE WHEN m.status IN ('verified', 'completed', 'resolved') THEN 1 ELSE 0 END) AS verified
        FROM migrations m JOIN repositories r ON r.id = m.repository_id
        WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND m.created_at >= ? AND m.created_at < ?`, [workspaceId, period.from, period.to]),
      tx.queryOne<{ created: number; merged: number }>(`SELECT COUNT(*) AS created,
        SUM(CASE WHEN pr.state = 'merged' THEN 1 ELSE 0 END) AS merged
        FROM pull_requests pr JOIN repositories r ON r.id = pr.repository_id
        WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND pr.created_at >= ? AND pr.created_at < ?`, [workspaceId, period.from, period.to]),
      tx.query<{ provider: string; count: number }>(`SELECT s.provider, COUNT(*) AS count FROM scans s
        JOIN repositories r ON r.id = s.repository_id
        WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.started_at >= ? AND s.started_at < ?
        GROUP BY s.provider ORDER BY count DESC, s.provider ASC LIMIT 100`, [workspaceId, period.from, period.to]),
      tx.query<{ repository_id: string; repository_name: string; count: number }>(`SELECT r.id AS repository_id, r.full_name AS repository_name, COUNT(*) AS count
        FROM findings f JOIN repositories r ON r.id = f.repository_id JOIN scans s ON s.id = f.scan_id
        WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed' AND f.created_at >= ? AND f.created_at < ?
        GROUP BY r.id, r.full_name ORDER BY count DESC, r.id ASC LIMIT 100`, [workspaceId, period.from, period.to]),
      tx.query<{ started_at: string; completed_at: string }>(`SELECT s.started_at, s.completed_at FROM scans s
        JOIN repositories r ON r.id = s.repository_id
        WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed' AND s.completed_at IS NOT NULL
          AND s.started_at >= ? AND s.started_at < ? AND s.completed_at >= s.started_at
        ORDER BY s.completed_at DESC LIMIT 5000`, [workspaceId, period.from, period.to]),
    ]);
    const bySeverity: Record<string, number> = {};
    let total = 0; let open = 0; let resolved = 0;
    for (const row of findings) {
      const count = Number(row.count); bySeverity[row.severity] = (bySeverity[row.severity] ?? 0) + count; total += count;
      if (row.status === 'resolved') resolved += count; else open += count;
    }
    const durations = durationRows.map((row) => Date.parse(row.completed_at) - Date.parse(row.started_at)).filter((value) => Number.isFinite(value) && value >= 0);
    let suppression: OrganizationAnalytics['suppression'] = { suppressed: 0, unsuppressed: 0, active: 0, completeness: 'unavailable' };
    try {
      const [events, active] = await Promise.all([
        tx.query<{ event_type: string; count: number }>(`SELECT event_type, COUNT(*) AS count FROM finding_triage_events
          WHERE workspace_id = ? AND created_at >= ? AND created_at < ? GROUP BY event_type`, [workspaceId, period.from, period.to]),
        tx.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM finding_suppressions WHERE workspace_id = ? AND status = \'active\'', [workspaceId]),
      ]);
      suppression = {
        suppressed: Number(events.find((row) => row.event_type === 'suppressed')?.count ?? 0),
        unsuppressed: Number(events.find((row) => row.event_type === 'unsuppressed')?.count ?? 0),
        active: Number(active?.count ?? 0),
        completeness: 'measured',
      };
    } catch {
      // Older databases may not have the optional suppression storage yet.
      // Keep the rest of the analytics response usable without claiming data.
    }
    return {
      workspaceId, period, evidence: { source: 'persisted_workspace_records', completeness: 'measured' },
      scans: { total: Number(scans?.total ?? 0), completed: Number(scans?.completed ?? 0), failed: Number(scans?.failed ?? 0) },
      findings: { total, open, resolved, bySeverity },
      migrations: { proposed: Number(migrations?.proposed ?? 0), verified: Number(migrations?.verified ?? 0) },
      pullRequests: { created: Number(pullRequests?.created ?? 0), merged: Number(pullRequests?.merged ?? 0) },
      scanDuration: {
        measured: durations.length,
        averageMs: durations.length ? Math.round(durations.reduce((sum, value) => sum + value, 0) / durations.length) : null,
        maxMs: durations.length ? Math.max(...durations) : null,
        completeness: durationRows.length >= 5000 ? 'unavailable' : 'measured',
      },
      providerTrends: providerRows.map((row) => ({ key: String(row.provider), count: Number(row.count) })),
      repositoryTrends: repositoryRows.map((row) => ({ key: String(row.repository_id), repositoryId: String(row.repository_id), repositoryName: String(row.repository_name ?? row.repository_id), count: Number(row.count) })),
      suppression,
    };
  }, sessionId);
}

export function analyticsCsv(data: OrganizationAnalytics): string {
  const cell = (value: string | number): string => typeof value === 'number' ? String(value) : /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
  const rows: Array<[string, string | number]> = [
    ['workspace_id', data.workspaceId], ['period_from', data.period.from], ['period_to', data.period.to],
    ['scans_total', data.scans.total], ['scans_completed', data.scans.completed], ['scans_failed', data.scans.failed],
    ['findings_total', data.findings.total], ['findings_open', data.findings.open], ['findings_resolved', data.findings.resolved],
    ['migrations_proposed', data.migrations.proposed], ['migrations_verified', data.migrations.verified],
    ['pull_requests_created', data.pullRequests.created], ['pull_requests_merged', data.pullRequests.merged],
    ['scan_duration_measured', data.scanDuration.measured], ['scan_duration_average_ms', data.scanDuration.averageMs ?? 'unavailable'],
    ['scan_duration_max_ms', data.scanDuration.maxMs ?? 'unavailable'], ['suppression_suppressed', data.suppression.suppressed],
    ['suppression_unsuppressed', data.suppression.unsuppressed], ['suppression_active', data.suppression.active],
    ...Object.entries(data.findings.bySeverity).map(([severity, count]) => [`findings_${severity}`, count] as [string, number]),
    ...data.providerTrends.map((item) => [`provider_${item.key}_scans`, item.count] as [string, number]),
    ...data.repositoryTrends.map((item) => [`repository_${item.repositoryId}_findings`, item.count] as [string, number]),
  ];
  return `metric,value\n${rows.map(([metric, value]) => `${cell(metric)},${cell(value)}`).join('\n')}\n`;
}

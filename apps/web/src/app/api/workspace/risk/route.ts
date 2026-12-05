import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { getDatabase } from '@/lib/server/db/index.js';
import { withPostgresTenantContext } from '@/lib/server/db/postgres-tenant-context.js';
import { PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest, organizationErrorResponse } from '@/lib/server/organization-route.js';
import { validateSafeId } from '@/lib/server/validation.js';

const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
const STATUSES = ['open', 'resolved', 'pr_created', 'planned', 'verification_failed'] as const;

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const query = new URL(req.url).searchParams;
    const severity = query.get('severity');
    const status = query.get('status');
    const provider = query.get('provider');
    const repositoryId = query.get('repositoryId');
    if (severity && !SEVERITIES.includes(severity as typeof SEVERITIES[number])) throw new Error('RISK_INVALID_FILTER');
    if (status && !STATUSES.includes(status as typeof STATUSES[number])) throw new Error('RISK_INVALID_FILTER');
    if (provider && (!/^[A-Za-z0-9_.:-]{1,64}$/.test(provider))) throw new Error('RISK_INVALID_FILTER');
    if (repositoryId && !validateSafeId(repositoryId).valid) throw new Error('RISK_INVALID_FILTER');
    const data = await withPostgresTenantContext(getDatabase(), user.id, workspace.id, async (tx) => {
      const findingFilters = [workspace.id] as unknown[];
      let findingWhere = `r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed'`;
      if (severity) { findingWhere += ' AND f.severity = ?'; findingFilters.push(severity); }
      if (status) { findingWhere += ' AND f.status = ?'; findingFilters.push(status); }
      if (provider) { findingWhere += ' AND f.provider = ?'; findingFilters.push(provider); }
      if (repositoryId) { findingWhere += ' AND r.id = ?'; findingFilters.push(repositoryId); }
      const [repositoryTotals, completedRepositories, severityRows, latest, findings] = await Promise.all([
        tx.queryOne<{ count: number }>("SELECT COUNT(*) AS count FROM repositories WHERE workspace_id = ? AND lifecycle = 'active'", [workspace.id]),
        tx.queryOne<{ count: number }>(`SELECT COUNT(DISTINCT r.id) AS count FROM repositories r JOIN scans s ON s.repository_id = r.id
          WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed'`, [workspace.id]),
        tx.query<{ severity: string; status: string; count: number }>(`SELECT f.severity, f.status, COUNT(*) AS count
          FROM findings f JOIN repositories r ON r.id = f.repository_id JOIN scans s ON s.id = f.scan_id
          WHERE ${findingWhere}
          GROUP BY f.severity, f.status`, findingFilters),
        tx.queryOne<{ completed_at: string | null }>(`SELECT MAX(s.completed_at) AS completed_at FROM scans s JOIN repositories r ON r.id = s.repository_id
          WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed'`, [workspace.id]),
        tx.query<Record<string, unknown>>(`SELECT f.id, f.repository_id, r.full_name, f.provider, f.change_id, f.severity, f.status, f.file_path, f.line_number, f.created_at
          FROM findings f JOIN repositories r ON r.id = f.repository_id JOIN scans s ON s.id = f.scan_id
          WHERE ${findingWhere}
          ORDER BY CASE f.severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END, f.created_at DESC, f.id DESC LIMIT 100`, findingFilters),
      ]);
      const counts = Object.fromEntries(SEVERITIES.map((severity) => [severity, { open: 0, resolved: 0, total: 0 }]));
      for (const row of severityRows) {
        if (!Object.hasOwn(counts, row.severity)) continue;
        const bucket = counts[row.severity as typeof SEVERITIES[number]]!;
        const count = Number(row.count);
        bucket.total += count;
        if (row.status === 'resolved') bucket.resolved += count;
        else bucket.open += count;
      }
      const repositoryCount = Number(repositoryTotals?.count ?? 0);
      const completedRepositoryCount = Number(completedRepositories?.count ?? 0);
      const latestCompletedAt = latest?.completed_at ?? null;
      const latestTime = latestCompletedAt ? Date.parse(latestCompletedAt) : Number.NaN;
      const stale = !Number.isFinite(latestTime) || Date.now() - latestTime > 24 * 60 * 60 * 1000;
      return {
        workspaceId: workspace.id,
        generatedAt: new Date().toISOString(),
        evidence: {
          status: repositoryCount === completedRepositoryCount ? 'COMPLETE' : completedRepositoryCount > 0 ? 'INCOMPLETE' : 'UNAVAILABLE',
          repositoryCount, completedRepositoryCount, latestCompletedAt, stale,
        },
        severity: counts,
        filters: { severity: severity ?? null, status: status ?? null, provider: provider ?? null, repositoryId: repositoryId ?? null },
        findings: findings.map((finding) => ({
          id: String(finding.id), repositoryId: String(finding.repository_id), repositoryName: String(finding.full_name ?? finding.repository_id),
          provider: String(finding.provider), changeId: String(finding.change_id), severity: String(finding.severity), status: String(finding.status),
          filePath: String(finding.file_path), lineNumber: Number(finding.line_number), createdAt: String(finding.created_at),
        })),
      };
    }, sessionId);
    return NextResponse.json(data, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof Error && error.message === 'RISK_INVALID_FILTER') return NextResponse.json({ error: 'Risk filters are invalid.', code: error.message }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    return organizationErrorResponse(error);
  }
}

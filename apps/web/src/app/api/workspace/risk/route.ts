import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { getDatabase } from '@/lib/server/db/index.js';
import { withPostgresTenantContext } from '@/lib/server/db/postgres-tenant-context.js';
import { PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest, organizationErrorResponse } from '@/lib/server/organization-route.js';

const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const data = await withPostgresTenantContext(getDatabase(), user.id, workspace.id, async (tx) => {
      const [repositoryTotals, completedRepositories, severityRows, latest] = await Promise.all([
        tx.queryOne<{ count: number }>("SELECT COUNT(*) AS count FROM repositories WHERE workspace_id = ? AND lifecycle = 'active'", [workspace.id]),
        tx.queryOne<{ count: number }>(`SELECT COUNT(DISTINCT r.id) AS count FROM repositories r JOIN scans s ON s.repository_id = r.id
          WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed'`, [workspace.id]),
        tx.query<{ severity: string; status: string; count: number }>(`SELECT f.severity, f.status, COUNT(*) AS count
          FROM findings f JOIN repositories r ON r.id = f.repository_id JOIN scans s ON s.id = f.scan_id
          WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed'
          GROUP BY f.severity, f.status`, [workspace.id]),
        tx.queryOne<{ completed_at: string | null }>(`SELECT MAX(s.completed_at) AS completed_at FROM scans s JOIN repositories r ON r.id = s.repository_id
          WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed'`, [workspace.id]),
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
      };
    }, sessionId);
    return NextResponse.json(data, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return organizationErrorResponse(error);
  }
}

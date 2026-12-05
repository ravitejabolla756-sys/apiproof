import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { listWorkspaceAuditPage, OrganizationServiceError } from '@/lib/server/organization-service.js';
import { organizationErrorResponse, PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest } from '@/lib/server/organization-route.js';

const SECURITY_ACTION_PREFIXES = ['auth.', 'workspace.', 'finding.', 'finding_workflow.', 'billing.', 'integration.', 'member.', 'notification.'];

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const query = new URL(req.url).searchParams;
    for (const key of ['cursor', 'action', 'targetType', 'search', 'from', 'before']) {
      if (query.getAll(key).length > 1) throw new OrganizationServiceError('Duplicate security parameter.', 'INVALID_AUDIT_FILTER');
    }
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const page = await listWorkspaceAuditPage(user.id, workspace.id, query.get('cursor') ?? undefined, 50, {
      ...(sessionId ? { sessionId } : {}),
      filters: {
        ...(query.get('action') ? { action: query.get('action')! } : {}),
        ...(query.get('targetType') ? { targetType: query.get('targetType')! } : {}),
        ...(query.get('search') ? { search: query.get('search')! } : {}),
        ...(query.get('from') ? { from: query.get('from')! } : {}),
        ...(query.get('before') ? { before: query.get('before')! } : {}),
      },
    });
    const counts: Record<string, number> = {};
    const targetTypeCounts: Record<string, number> = {};
    for (const event of page.events) {
      if (SECURITY_ACTION_PREFIXES.some((prefix) => event.action.startsWith(prefix))) {
        counts[event.action] = (counts[event.action] ?? 0) + 1;
        targetTypeCounts[event.targetType] = (targetTypeCounts[event.targetType] ?? 0) + 1;
      }
    }
    return NextResponse.json({
      workspaceId: workspace.id,
      evidence: { source: 'workspace_audit_events', redacted: true, scope: 'workspace', pageSize: page.events.length, pageLimit: 50, complete: page.nextCursor === null },
      actionCounts: counts,
      targetTypeCounts,
      events: page.events,
      nextCursor: page.nextCursor,
    }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof OrganizationServiceError) return organizationErrorResponse(error);
    return organizationErrorResponse(error);
  }
}

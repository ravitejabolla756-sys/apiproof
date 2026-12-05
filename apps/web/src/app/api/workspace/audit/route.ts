import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest, organizationErrorResponse } from '@/lib/server/organization-route.js';
import { listWorkspaceAuditPage, OrganizationServiceError } from '@/lib/server/organization-service.js';

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const query = new URL(req.url).searchParams;
    for (const key of ['workspaceId', 'cursor', 'action', 'targetType', 'from', 'before']) {
      if (query.getAll(key).length > 1) throw new OrganizationServiceError('Duplicate audit parameter.', 'INVALID_AUDIT_FILTER');
    }
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const filters = {
      ...(query.get('action') ? { action: query.get('action')! } : {}),
      ...(query.get('targetType') ? { targetType: query.get('targetType')! } : {}),
      ...(query.get('from') ? { from: query.get('from')! } : {}),
      ...(query.get('before') ? { before: query.get('before')! } : {}),
    };
    const sessionId = extractSessionId(req);
    const page = await listWorkspaceAuditPage(user.id, workspace.id, query.get('cursor') ?? undefined, undefined, {
      ...(sessionId ? { sessionId } : {}),
      filters,
    });
    return NextResponse.json(page, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return organizationErrorResponse(error);
  }
}

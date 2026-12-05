import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { listOrganizationNotificationPreviews, previewOrganizationNotification, summarizeOrganizationNotificationPreviews, type OrganizationNotificationEvent } from '@/lib/server/organization-notifications/preview.js';
import { PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest } from '@/lib/server/organization-route.js';
import { assertCsrfProtection, badRequestResponse, forbiddenCsrfResponse } from '@/lib/server/validation.js';

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const query = new URL(req.url).searchParams;
    const repositoryId = query.get('repositoryId') ?? undefined;
    const sessionId = extractSessionId(req);
    if (query.get('mode') === 'digest') {
      const digest = await summarizeOrganizationNotificationPreviews({ workspaceId: workspace.id, actorUserId: user.id, ...(repositoryId ? { repositoryId } : {}), ...(query.get('from') ? { from: query.get('from')! } : {}), ...(query.get('to') ? { to: query.get('to')! } : {}), ...(sessionId ? { sessionId } : {}) });
      return NextResponse.json({ digest }, { headers: PRIVATE_NO_STORE_HEADERS });
    }
    const previews = await listOrganizationNotificationPreviews({ workspaceId: workspace.id, actorUserId: user.id, ...(repositoryId ? { repositoryId } : {}), ...(sessionId ? { sessionId } : {}) });
    return NextResponse.json({ previews }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'ORGANIZATION_NOTIFICATION_FAILED';
    const status = code.includes('FORBIDDEN') ? 403 : code.includes('NOT_FOUND') ? 404 : code.includes('UNAVAILABLE') ? 503 : 400;
    return NextResponse.json({ error: 'Notification previews could not be loaded.', code }, { status, headers: PRIVATE_NO_STORE_HEADERS });
  }
}

export async function POST(req: Request) {
  const csrf = assertCsrfProtection(req);
  if (!csrf.valid) return forbiddenCsrfResponse(csrf.error);
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const body = await req.json() as Record<string, unknown>;
    const eventType = body.eventType;
    if (typeof body.repositoryId !== 'string' || typeof body.subjectId !== 'string'
        || typeof eventType !== 'string' || !['security', 'findings', 'scan_failure', 'migration', 'provider_change'].includes(eventType)) {
      return badRequestResponse('repositoryId, subjectId and a supported eventType are required.');
    }
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const preview = await previewOrganizationNotification({
      workspaceId: workspace.id, actorUserId: user.id, repositoryId: body.repositoryId, subjectId: body.subjectId,
      eventType: eventType as OrganizationNotificationEvent,
      ...(typeof body.severity === 'string' ? { severity: body.severity as 'low' | 'medium' | 'high' | 'critical' } : {}),
      ...(sessionId ? { sessionId } : {}),
    });
    return NextResponse.json(preview, { status: 201, headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof SyntaxError) return badRequestResponse('Request body must be valid JSON.');
    const code = error instanceof Error ? error.message : 'ORGANIZATION_NOTIFICATION_FAILED';
    const status = code.includes('FORBIDDEN') ? 403 : code.includes('NOT_FOUND') ? 404 : code.includes('UNAVAILABLE') ? 503 : 400;
    return NextResponse.json({ error: 'Notification preview could not be created.', code }, { status, headers: PRIVATE_NO_STORE_HEADERS });
  }
}

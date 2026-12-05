import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { listOrganizationNotificationPolicies, parseNotificationPolicies, updateOrganizationNotificationPolicies } from '@/lib/server/organization-notifications/policies.js';
import { PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest } from '@/lib/server/organization-route.js';
import { assertCsrfProtection, forbiddenCsrfResponse } from '@/lib/server/validation.js';

function responseFor(error: unknown): Response {
  const code = error instanceof Error ? error.message : 'ORGANIZATION_NOTIFICATION_POLICY_FAILED';
  const status = code.includes('FORBIDDEN') ? 403 : code.includes('NOT_FOUND') ? 404 : code.includes('UNAVAILABLE') ? 503 : 400;
  return NextResponse.json({ error: 'Notification policies could not be processed.', code }, { status, headers: PRIVATE_NO_STORE_HEADERS });
}

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const policies = await listOrganizationNotificationPolicies({ workspaceId: workspace.id, actorUserId: user.id, sessionId: extractSessionId(req) });
    return NextResponse.json({ policies }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) { return responseFor(error); }
}

export async function PATCH(req: Request) {
  const csrf = assertCsrfProtection(req);
  if (!csrf.valid) return forbiddenCsrfResponse(csrf.error);
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const body = await req.json() as { policies?: unknown };
    const policies = parseNotificationPolicies(body.policies);
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const updated = await updateOrganizationNotificationPolicies({ workspaceId: workspace.id, actorUserId: user.id, sessionId: extractSessionId(req), policies });
    return NextResponse.json({ policies: updated, delivery: 'preview_only' }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'Request body must be valid JSON.', code: 'ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    return responseFor(error);
  }
}

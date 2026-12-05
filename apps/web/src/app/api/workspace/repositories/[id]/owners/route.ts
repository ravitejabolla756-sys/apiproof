import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { resolveWorkspaceForRequest, PRIVATE_NO_STORE_HEADERS } from '@/lib/server/organization-route.js';
import { assertCsrfProtection, badRequestResponse, forbiddenCsrfResponse } from '@/lib/server/validation.js';
import { listRepositoryOwners, replaceRepositoryOwners } from '@/lib/server/ownership/service.js';

type Context = { params: Promise<{ id: string }> };

function failure(error: unknown): Response {
  const code = error instanceof Error ? error.message : 'OWNERSHIP_FAILED';
  const status = code === 'OWNERSHIP_FORBIDDEN' ? 403 : code === 'OWNERSHIP_NOT_FOUND' ? 404 : code === 'OWNERSHIP_UNAVAILABLE' ? 503 : 400;
  return NextResponse.json({ error: 'Repository ownership is unavailable.', code }, { status, headers: PRIVATE_NO_STORE_HEADERS });
}

export async function GET(req: Request, context: Context) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const { id } = await context.params;
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const owners = await listRepositoryOwners(id, { workspaceId: workspace.id, actorUserId: user.id, ...(sessionId ? { sessionId } : {}) });
    return NextResponse.json({ repositoryId: id, owners }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) { return failure(error); }
}

export async function PUT(req: Request, context: Context) {
  const csrf = assertCsrfProtection(req);
  if (!csrf.valid) return forbiddenCsrfResponse(csrf.error);
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const body = await req.json() as Record<string, unknown>;
    if (!Array.isArray(body.ownerUserIds) || body.ownerUserIds.some((value) => typeof value !== 'string')) return badRequestResponse('ownerUserIds must be an array of workspace user IDs.');
    const { id } = await context.params;
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const owners = await replaceRepositoryOwners(id, body.ownerUserIds as string[], { workspaceId: workspace.id, actorUserId: user.id, ...(sessionId ? { sessionId } : {}) });
    return NextResponse.json({ repositoryId: id, owners }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof SyntaxError) return badRequestResponse('Request body must be valid JSON.');
    return failure(error);
  }
}

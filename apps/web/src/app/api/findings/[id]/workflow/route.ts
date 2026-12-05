import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { getDatabase } from '@/lib/server/db/index.js';
import { getFindingWorkflow, updateFindingWorkflows } from '@/lib/server/finding-workflow/service.js';
import { FindingWorkflowError } from '@/lib/server/finding-workflow/types.js';
import { PRIVATE_NO_STORE_HEADERS } from '@/lib/server/organization-route.js';
import { assertCsrfProtection, forbiddenCsrfResponse } from '@/lib/server/validation.js';
import { requireFindingAccess } from '@/lib/server/workspace-service.js';

function workflowErrorResponse(error: unknown): Response {
  if (error instanceof FindingWorkflowError) {
    const status = error.code === 'FINDING_NOT_FOUND' ? 404 : error.code === 'FINDING_WORKFLOW_FORBIDDEN' ? 403 : error.code === 'FINDING_WORKFLOW_UNAVAILABLE' ? 503 : error.code === 'FINDING_WORKFLOW_CONFLICT' ? 409 : 400;
    return NextResponse.json({ error: error.message, code: error.code }, { status, headers: PRIVATE_NO_STORE_HEADERS });
  }
  console.error('Finding workflow request failed:', { code: 'FINDING_WORKFLOW_FAILED', cause: error instanceof Error ? error.name : 'unknown' });
  return NextResponse.json({ error: 'Finding workflow is temporarily unavailable.', code: 'FINDING_WORKFLOW_FAILED' }, { status: 503, headers: PRIVATE_NO_STORE_HEADERS });
}

async function actorForRequest(req: Request, findingId: string, userId: string) {
  const access = await requireFindingAccess(findingId, userId);
  const sessionId = extractSessionId(req);
  if (!sessionId) throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
  return { workspaceId: access.repository.workspace_id, actorUserId: userId, sessionId };
}

export async function GET(req: Request, props: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const { id } = await props.params;
    const actor = await actorForRequest(req, id, user.id);
    const beforeValue = new URL(req.url).searchParams.get('before');
    const before = beforeValue === null ? undefined : Number(beforeValue);
    const result = await getFindingWorkflow(getDatabase(), { ...actor, findingId: id }, before);
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return workflowErrorResponse(error);
  }
}

export async function PATCH(req: Request, props: { params: Promise<{ id: string }> }) {
  const csrf = assertCsrfProtection(req);
  if (!csrf.valid) return forbiddenCsrfResponse(csrf.error);
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const { id } = await props.params;
    const actor = await actorForRequest(req, id, user.id);
    const change = await req.json();
    const [result] = await updateFindingWorkflows(getDatabase(), actor, [{ findingId: id, change }]);
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'Request body must be valid JSON.', code: 'FINDING_WORKFLOW_INVALID_INPUT' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    return workflowErrorResponse(error);
  }
}

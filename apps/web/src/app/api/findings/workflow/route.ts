import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { getDatabase } from '@/lib/server/db/index.js';
import { FINDING_WORKFLOW_BATCH_LIMIT, updateFindingWorkflows } from '@/lib/server/finding-workflow/service.js';
import { FindingWorkflowError } from '@/lib/server/finding-workflow/types.js';
import type { FindingWorkflowChange } from '@/lib/server/finding-workflow/types.js';
import { PRIVATE_NO_STORE_HEADERS } from '@/lib/server/organization-route.js';
import { assertCsrfProtection, forbiddenCsrfResponse } from '@/lib/server/validation.js';
import { requireFindingAccess } from '@/lib/server/workspace-service.js';

function workflowErrorResponse(error: unknown): Response {
  if (error instanceof FindingWorkflowError) {
    const status = error.code === 'FINDING_NOT_FOUND' ? 404
      : error.code === 'FINDING_WORKFLOW_FORBIDDEN' ? 403
        : error.code === 'FINDING_WORKFLOW_UNAVAILABLE' ? 503
          : error.code === 'FINDING_WORKFLOW_CONFLICT' ? 409 : 400;
    return NextResponse.json({ error: error.message, code: error.code }, { status, headers: PRIVATE_NO_STORE_HEADERS });
  }
  console.error('Bulk finding workflow request failed:', { code: 'FINDING_WORKFLOW_FAILED', cause: error instanceof Error ? error.name : 'unknown' });
  return NextResponse.json({ error: 'Finding workflow is temporarily unavailable.', code: 'FINDING_WORKFLOW_FAILED' }, { status: 503, headers: PRIVATE_NO_STORE_HEADERS });
}

export async function PATCH(req: Request) {
  const csrf = assertCsrfProtection(req);
  if (!csrf.valid) return forbiddenCsrfResponse(csrf.error);
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const body = await req.json() as { mutations?: unknown };
    if (!Array.isArray(body.mutations) || body.mutations.length < 1 || body.mutations.length > FINDING_WORKFLOW_BATCH_LIMIT) {
      throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
    }
    const mutations = body.mutations as Array<{ findingId?: unknown; change?: unknown }>;
    if (mutations.some((mutation) => !mutation || typeof mutation !== 'object' || typeof mutation.findingId !== 'string')) {
      throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
    }
    const firstMutation = mutations[0];
    if (!firstMutation) throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
    const accessRecords = await Promise.all(mutations.map((mutation) => requireFindingAccess(mutation.findingId as string, user.id)));
    const access = accessRecords[0];
    if (!access || accessRecords.some((record) => record.workspace.id !== access.workspace.id)) {
      throw new FindingWorkflowError('FINDING_NOT_FOUND');
    }
    const sessionId = extractSessionId(req);
    if (!sessionId) throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
    const actor = { workspaceId: access.repository.workspace_id, actorUserId: user.id, sessionId };
    const result = await updateFindingWorkflows(getDatabase(), actor, mutations.map((mutation) => ({ findingId: mutation.findingId as string, change: mutation.change as FindingWorkflowChange })));
    return NextResponse.json({ results: result }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'Request body must be valid JSON.', code: 'FINDING_WORKFLOW_INVALID_INPUT' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    return workflowErrorResponse(error);
  }
}

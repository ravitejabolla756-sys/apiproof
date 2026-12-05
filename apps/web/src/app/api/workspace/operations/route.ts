import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/server/auth.js';
import { readOrganizationOperations } from '@/lib/server/organization-operations/service.js';
import { organizationErrorResponse, PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest } from '@/lib/server/organization-route.js';

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const data = await readOrganizationOperations(workspace.id, user.id);
    return NextResponse.json(data, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof Error && error.message === 'OPERATIONS_UNAVAILABLE') return NextResponse.json({ error: 'Organization operations are unavailable.', code: error.message }, { status: 503, headers: PRIVATE_NO_STORE_HEADERS });
    return organizationErrorResponse(error);
  }
}

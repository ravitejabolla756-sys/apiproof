import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { CampaignError, campaignId, parseCampaignCreation, parseCampaignTransition } from '@/lib/server/campaigns/contract.js';
import { createCampaign, getCampaignDetail, listCampaigns, transitionCampaign } from '@/lib/server/campaigns/service.js';
import { organizationErrorResponse, PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest } from '@/lib/server/organization-route.js';
import { assertCsrfProtection, forbiddenCsrfResponse } from '@/lib/server/validation.js';

function campaignErrorResponse(error: unknown): Response {
  if (error instanceof CampaignError) return NextResponse.json({ error: error.message, code: error.code }, { status: error.status, headers: PRIVATE_NO_STORE_HEADERS });
  return organizationErrorResponse(error);
}

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const actor = { workspaceId: workspace.id, actorUserId: user.id, ...(sessionId ? { sessionId } : {}) };
    const id = new URL(req.url).searchParams.get('id');
    return NextResponse.json(id ? await getCampaignDetail(campaignId(id, 'id'), actor) : { campaigns: await listCampaigns(actor) }, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    return campaignErrorResponse(error);
  }
}

export async function POST(req: Request) {
  const csrf = assertCsrfProtection(req);
  if (!csrf.valid) return forbiddenCsrfResponse(csrf.error);
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  const idempotencyKey = req.headers.get('idempotency-key');
  if (!idempotencyKey) return NextResponse.json({ error: 'Idempotency-Key is required.', code: 'CAMPAIGN_INVALID_REQUEST' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const body = parseCampaignCreation(await req.json());
    const sessionId = extractSessionId(req);
    const detail = await createCampaign(body, { workspaceId: workspace.id, actorUserId: user.id, ...(sessionId ? { sessionId } : {}) }, idempotencyKey);
    return NextResponse.json(detail, { status: 201, headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'Request body must be valid JSON.', code: 'CAMPAIGN_INVALID_REQUEST' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    return campaignErrorResponse(error);
  }
}

export async function PATCH(req: Request) {
  const csrf = assertCsrfProtection(req);
  if (!csrf.valid) return forbiddenCsrfResponse(csrf.error);
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  const idempotencyKey = req.headers.get('idempotency-key');
  if (!idempotencyKey) return NextResponse.json({ error: 'Idempotency-Key is required.', code: 'CAMPAIGN_INVALID_REQUEST' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const id = campaignId(new URL(req.url).searchParams.get('id'), 'id');
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const transition = parseCampaignTransition(await req.json());
    const sessionId = extractSessionId(req);
    const detail = await transitionCampaign(id, transition, { workspaceId: workspace.id, actorUserId: user.id, ...(sessionId ? { sessionId } : {}) }, idempotencyKey);
    return NextResponse.json(detail, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof SyntaxError) return NextResponse.json({ error: 'Request body must be valid JSON.', code: 'CAMPAIGN_INVALID_REQUEST' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    return campaignErrorResponse(error);
  }
}

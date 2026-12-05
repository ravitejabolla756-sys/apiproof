import { NextResponse } from 'next/server';
import { extractSessionId, getCurrentUser } from '@/lib/server/auth.js';
import { analyticsCsv, parseAnalyticsPeriod, readOrganizationAnalytics } from '@/lib/server/organization-analytics/service.js';
import { organizationErrorResponse, PRIVATE_NO_STORE_HEADERS, resolveWorkspaceForRequest } from '@/lib/server/organization-route.js';

export async function GET(req: Request) {
  const user = await getCurrentUser(req);
  if (!user) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const query = new URL(req.url).searchParams;
    const period = parseAnalyticsPeriod(query.get('from'), query.get('to'));
    const workspace = await resolveWorkspaceForRequest(req, user.id);
    const sessionId = extractSessionId(req);
    const result = await readOrganizationAnalytics(workspace.id, user.id, period, sessionId);
    if (query.get('format') === 'csv') return new Response(analyticsCsv(result), { headers: { ...PRIVATE_NO_STORE_HEADERS, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="my-owl-analytics.csv"' } });
    return NextResponse.json(result, { headers: PRIVATE_NO_STORE_HEADERS });
  } catch (error) {
    if (error instanceof Error && error.message === 'ANALYTICS_INVALID_PERIOD') return NextResponse.json({ error: 'A valid UTC period of at most one year is required.', code: error.message }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    return organizationErrorResponse(error);
  }
}

import type { NextRequest } from 'next/server';
import { NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { getProviderChangeSource, refreshAllProviderChangelogs, refreshCustomProviderSource, refreshProviderChangelog, registerCustomProviderChangeSource, type CustomProviderChangeSourceInput } from '../../../../lib/server/provider-change-monitor.js';
import { processRepositoryRescans } from '../../../../lib/server/repository-rescan-worker.js';
import { PRIVATE_NO_STORE_HEADERS } from '../../../../lib/server/organization-route.js';
import { verifyInternalWorkerRequest } from '../../../../lib/server/worker-auth.js';
import { checkRateLimit } from '../../../../lib/server/rate-limit.js';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
const MAX_REQUEST_BODY_BYTES = 8_192;

function isAuthorized(request: NextRequest): boolean {
  return verifyInternalWorkerRequest(request);
}

function isSourceAdminAuthorized(request: NextRequest): boolean {
  const expected = process.env.APIPROOF_PROVIDER_SOURCE_ADMIN_TOKEN?.trim() ?? '';
  const workerSecret = process.env.WORKER_AUTH_SECRET?.trim() ?? '';
  const supplied = request.headers.get('x-provider-source-admin-token') ?? '';
  if (!expected || !workerSecret || expected === workerSecret || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied, 'utf8'), Buffer.from(expected, 'utf8'));
}

async function run(request: NextRequest): Promise<NextResponse> {
  const workerAuthorized = isAuthorized(request);
  const sourceAdminAuthorized = isSourceAdminAuthorized(request);
  if (sourceAdminAuthorized) {
    try {
      const limit = await checkRateLimit('provider-source-admin:valid-owner-token', 10, 15 * 60_000, { failClosed: true });
      if (!limit.allowed) return NextResponse.json({ error: 'Too many source administration requests.', code: 'RATE_LIMIT_EXCEEDED' }, { status: 429, headers: { ...PRIVATE_NO_STORE_HEADERS, 'Retry-After': String(Math.max(1, Math.ceil(limit.resetInMs / 1_000))) } });
    } catch {
      return NextResponse.json({ error: 'Source administration is temporarily unavailable.', code: 'RATE_LIMIT_STORE_UNAVAILABLE' }, { status: 503, headers: PRIVATE_NO_STORE_HEADERS });
    }
  }
  if (request.method === 'GET' && sourceAdminAuthorized && !workerAuthorized) return NextResponse.json({ error: 'Custom source registration requires POST.', code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { ...PRIVATE_NO_STORE_HEADERS, Allow: 'POST' } });
  if (!workerAuthorized && !sourceAdminAuthorized) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  let body: { action?: unknown; providerId?: unknown; sourceId?: unknown; source?: unknown } = {};
  if (request.method === 'POST') {
    const declaredLength = Number(request.headers.get('content-length'));
    if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BODY_BYTES) return NextResponse.json({ error: 'Request body is too large.', code: 'REQUEST_BODY_TOO_LARGE' }, { status: 413, headers: PRIVATE_NO_STORE_HEADERS });
    const reader = request.body?.getReader();
    if (reader) {
      const chunks: Uint8Array[] = [];
      let total = 0;
      try {
        while (true) {
          const next = await reader.read();
          if (next.done) break;
          if (!next.value) continue;
          total += next.value.byteLength;
          if (total > MAX_REQUEST_BODY_BYTES) {
            await reader.cancel();
            return NextResponse.json({ error: 'Request body is too large.', code: 'REQUEST_BODY_TOO_LARGE' }, { status: 413, headers: PRIVATE_NO_STORE_HEADERS });
          }
          chunks.push(next.value);
        }
      } finally {
        reader.releaseLock();
      }
      if (total > 0) {
        try {
          body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))))) as typeof body;
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('INVALID_JSON_OBJECT');
        } catch {
          return NextResponse.json({ error: 'Request body must be a JSON object.', code: 'REQUEST_BODY_INVALID' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
        }
      }
    }
  }
  let providerId: string | undefined;
  let sourceId: string | undefined;
  let customSource: CustomProviderChangeSourceInput | undefined;
  if (body.action === 'register_custom_source') {
      if (typeof body.source !== 'object' || body.source === null || Array.isArray(body.source)) return NextResponse.json({ error: 'Invalid custom source.', code: 'CUSTOM_SOURCE_INVALID' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
      const source = body.source as Record<string, unknown>;
      const keys = Object.keys(source).sort().join(',');
      if (keys !== 'id,providerId,sourceType,sourceUrl'
        || typeof source.id !== 'string' || typeof source.providerId !== 'string'
        || typeof source.sourceUrl !== 'string' || typeof source.sourceType !== 'string') return NextResponse.json({ error: 'Invalid custom source.', code: 'CUSTOM_SOURCE_INVALID' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
      customSource = source as CustomProviderChangeSourceInput;
  } else {
    if (typeof body.providerId === 'string') providerId = body.providerId;
    if (typeof body.sourceId === 'string') sourceId = body.sourceId;
  }
  if (customSource) {
    if (request.method !== 'POST') return NextResponse.json({ error: 'Custom source registration requires POST.', code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { ...PRIVATE_NO_STORE_HEADERS, Allow: 'POST' } });
    if (!sourceAdminAuthorized) return NextResponse.json({ error: 'Custom source administration requires owner authorization.', code: 'SOURCE_ADMIN_REQUIRED' }, { status: 403, headers: PRIVATE_NO_STORE_HEADERS });
    try {
      await registerCustomProviderChangeSource(customSource);
      console.info('provider_custom_source_registered', { sourceId: customSource.id, providerId: customSource.providerId });
      return NextResponse.json({ ok: true, sourceId: customSource.id, providerId: customSource.providerId, registered: true }, { status: 201, headers: PRIVATE_NO_STORE_HEADERS });
    } catch (error) {
      const code = error instanceof Error && /^[A-Z0-9_:-]+$/.test(error.message) ? error.message : 'CUSTOM_SOURCE_REGISTRATION_FAILED';
      return NextResponse.json({ error: 'Custom source could not be registered.', code }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
    }
  }
  if (!workerAuthorized) return NextResponse.json({ error: 'Unauthorized', code: 'UNAUTHORIZED' }, { status: 401, headers: PRIVATE_NO_STORE_HEADERS });
  if (providerId && sourceId) return NextResponse.json({ error: 'Choose one source identity.', code: 'SOURCE_IDENTITY_AMBIGUOUS' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
  if (providerId && !getProviderChangeSource(providerId)) return NextResponse.json({ error: 'Unknown provider source.', code: 'UNKNOWN_PROVIDER_SOURCE' }, { status: 400, headers: PRIVATE_NO_STORE_HEADERS });
  try {
    const results = providerId ? [await refreshProviderChangelog(providerId)]
      : sourceId ? [await refreshCustomProviderSource(sourceId)]
        : await refreshAllProviderChangelogs();
    const failed = results.filter((result) => result.status === 'failed');
    const rescanProcessing = sourceId ? null : await processRepositoryRescans({ includeScheduled: false, batchSize: 10 });
    return NextResponse.json({
      ok: failed.length === 0,
      results,
      attempted: results.filter((result) => result.status !== 'skipped').length,
      skipped: results.filter((result) => result.status === 'skipped').length,
      changed: results.filter((result) => result.status === 'changed').length,
      failed: failed.length,
      rescanProcessing,
    // The scheduler uses curl --fail-with-body. A 207 would leave a partially
    // failed monitoring run looking successful to the hosted job.
    }, { status: failed.length > 0 ? 503 : 200, headers: PRIVATE_NO_STORE_HEADERS });
  } catch {
    return NextResponse.json({ ok: false, error: 'Provider change refresh is temporarily unavailable.', code: 'PROVIDER_CHANGE_REFRESH_FAILED' }, { status: 503, headers: PRIVATE_NO_STORE_HEADERS });
  }
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  return run(request);
}

export async function POST(request: NextRequest): Promise<NextResponse> {
  return run(request);
}

export async function DELETE(): Promise<NextResponse> {
  return NextResponse.json({ error: 'Method not allowed', code: 'METHOD_NOT_ALLOWED' }, { status: 405, headers: { ...PRIVATE_NO_STORE_HEADERS, Allow: 'GET, POST' } });
}

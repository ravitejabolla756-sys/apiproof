import { createHash } from 'node:crypto';
import { NextResponse } from 'next/server';
import { PRODUCTION_COMPATIBILITY_REGISTRY } from '@apiproof/providers';
import { CompatibilityIntelligenceRecordSchema, CompatibilityIntelligenceResponseV1Schema, type CompatibilityIntelligenceRecord } from '@apiproof/shared';
import { getCurrentUser } from '../../../../../lib/server/auth.js';

export const runtime = 'nodejs';

const PRIVATE_NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0', Vary: 'Cookie' };
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const PROVIDER_ID = /^[a-z][a-z0-9-]{0,63}$/;

interface CursorPayload {
  version: 1;
  dataVersion: string;
  providerId: string | null;
  afterProviderId: string;
  afterChangeId: string;
}

function encodeCursor(payload: CursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeCursor(raw: string): CursorPayload | null {
  if (!/^[A-Za-z0-9_-]{1,1024}$/.test(raw)) return null;
  try {
    const value: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const candidate = value as Partial<CursorPayload>;
    if (candidate.version !== 1
      || typeof candidate.dataVersion !== 'string' || !/^[a-f0-9]{64}$/.test(candidate.dataVersion)
      || !(candidate.providerId === null || (typeof candidate.providerId === 'string' && PROVIDER_ID.test(candidate.providerId)))
      || typeof candidate.afterProviderId !== 'string' || !PROVIDER_ID.test(candidate.afterProviderId)
      || typeof candidate.afterChangeId !== 'string' || candidate.afterChangeId.length < 1 || candidate.afterChangeId.length > 128) return null;
    return candidate as CursorPayload;
  } catch {
    return null;
  }
}

function badRequest(code: string, message: string): NextResponse {
  return NextResponse.json({ error: message, code }, { status: 400, headers: PRIVATE_NO_STORE });
}

function readPageSize(raw: string | null): number | null {
  if (raw === null) return DEFAULT_PAGE_SIZE;
  if (!/^[1-9][0-9]{0,2}$/.test(raw)) return null;
  const value = Number(raw);
  return value <= MAX_PAGE_SIZE ? value : null;
}

function publicRecords(): CompatibilityIntelligenceRecord[] {
  return PRODUCTION_COMPATIBILITY_REGISTRY.changes
    .filter((change) => change.review.status === 'reviewed' && change.review.provenance === 'official')
    .map((change) => CompatibilityIntelligenceRecordSchema.parse({
      providerId: change.providerId,
      changeId: change.changeId,
      title: change.title,
      description: change.description,
      changeType: change.changeType,
      officialSourceUrl: change.officialSourceUrl,
      sourceType: change.sourceType,
      publishedAt: change.publishedAt ?? null,
      effectiveAt: change.effectiveAt ?? null,
      removalAt: change.removalAt ?? null,
      severity: change.severity,
      reviewStatus: 'reviewed',
      provenance: 'official',
      applicabilityScope: change.applicabilityScope,
      affectedPackages: change.affectedPackages ?? [],
      affectedVersionRange: change.affectedVersionRange ?? null,
      apiOperationPatterns: change.apiOperationPatterns,
      parameterConditions: change.parameterConditions ?? [],
      affectedModels: change.affectedModels,
      affectedResources: change.affectedResources,
      affectedEndpoints: change.affectedEndpoints,
      affectedDomains: change.affectedDomains ?? [],
      authOrHeaderPatterns: change.authOrHeaderPatterns,
      affectedParameters: change.affectedParameters,
      affectedResponseFields: change.affectedResponseFields,
      replacement: change.replacement ?? null,
      enumMetadata: change.enumMetadata ?? null,
      apiVersionMetadata: change.apiVersionMetadata ?? null,
      evidence: change.evidence,
    }))
    .sort((left, right) => left.providerId.localeCompare(right.providerId, 'en') || left.changeId.localeCompare(right.changeId, 'en'));
}

export async function GET(request: Request): Promise<NextResponse> {
  const user = await getCurrentUser(request);
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401, headers: PRIVATE_NO_STORE });

  const url = new URL(request.url);
  const providerValues = url.searchParams.getAll('provider');
  const limitValues = url.searchParams.getAll('limit');
  const cursorValues = url.searchParams.getAll('cursor');
  const unknownParameters = [...new Set([...url.searchParams.keys()].filter((key) => !['provider', 'limit', 'cursor'].includes(key)))];
  if (unknownParameters.length > 0) return badRequest('UNKNOWN_QUERY_PARAMETER', 'One or more query parameters are not supported.');
  if (providerValues.length > 1 || limitValues.length > 1 || cursorValues.length > 1) return badRequest('INVALID_QUERY', 'Query parameters must not be repeated.');

  const providerId = providerValues[0] ?? null;
  if (providerId !== null && !PROVIDER_ID.test(providerId)) return badRequest('INVALID_PROVIDER', 'Provider identifier is invalid.');
  const limit = readPageSize(limitValues[0] ?? null);
  if (limit === null) return badRequest('INVALID_LIMIT', `Limit must be an integer from 1 to ${MAX_PAGE_SIZE}.`);

  const allRecords = publicRecords();
  const records = allRecords.filter((record) => providerId === null || record.providerId === providerId);
  const dataVersion = createHash('sha256').update(JSON.stringify(allRecords), 'utf8').digest('hex');
  let startIndex = 0;
  const cursor = cursorValues[0];
  if (cursor !== undefined) {
    const decoded = decodeCursor(cursor);
    if (!decoded || decoded.dataVersion !== dataVersion || decoded.providerId !== providerId) return badRequest('INVALID_CURSOR', 'Cursor is invalid or no longer matches this data set and filter.');
    const index = records.findIndex((record) => record.providerId === decoded.afterProviderId && record.changeId === decoded.afterChangeId);
    if (index < 0) return badRequest('INVALID_CURSOR', 'Cursor position is not available in this data set.');
    startIndex = index + 1;
  }

  const pageRecords = records.slice(startIndex, startIndex + limit);
  const hasMore = startIndex + pageRecords.length < records.length;
  const last = pageRecords.at(-1);
  const body = CompatibilityIntelligenceResponseV1Schema.parse({
    apiVersion: 'v1',
    dataVersion,
    page: {
      limit,
      totalRecords: records.length,
      nextCursor: hasMore && last ? encodeCursor({ version: 1, dataVersion, providerId, afterProviderId: last.providerId, afterChangeId: last.changeId }) : null,
    },
    records: pageRecords,
  });
  return NextResponse.json(body, { headers: PRIVATE_NO_STORE });
}

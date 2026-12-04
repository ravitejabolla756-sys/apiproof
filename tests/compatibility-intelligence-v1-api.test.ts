import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { CompatibilityIntelligenceResponseV1Schema, type CompatibilityIntelligenceResponseV1 } from '@apiproof/shared';

function parseResponse(body: unknown): CompatibilityIntelligenceResponseV1 {
  return CompatibilityIntelligenceResponseV1Schema.parse(body) as CompatibilityIntelligenceResponseV1;
}
import { GET } from '../apps/web/src/app/api/v1/compatibility/intelligence/route.js';
import { createUserWithSession } from '../apps/web/src/lib/server/auth.js';
import { closeDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';

const DB_PATH = path.resolve('.tmp/compatibility-intelligence-v1-api.db');

describe('GET /api/v1/compatibility/intelligence', () => {
  beforeEach(() => {
    process.env.APIPROOF_SECRET = 'compatibility-intelligence-test-secret-at-least-32-chars';
    process.env.APIPROOF_DB_PATH = DB_PATH;
    if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
    initDatabase(DB_PATH);
  });

  afterEach(async () => {
    await closeDatabase();
    if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
  });

  async function authorizedRequest(url: string) {
    const { session } = await createUserWithSession(`intelligence-${Math.random().toString(36).slice(2)}@example.invalid`, 'Strong-password-1!', 'API User');
    return GET(new Request(url, { headers: { cookie: `apiproof_session=${session.id}` } }));
  }

  it('requires authentication before returning compatibility intelligence', async () => {
    const response = await GET(new Request('http://localhost/api/v1/compatibility/intelligence'));
    expect(response.status).toBe(401);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('returns the versioned strict contract and traverses stable cursor pages without duplicates', async () => {
    const firstResponse = await authorizedRequest('http://localhost/api/v1/compatibility/intelligence?limit=2');
    expect(firstResponse.status).toBe(200);
    expect(firstResponse.headers.get('cache-control')).toContain('no-store');
    const first = parseResponse(await firstResponse.json());
    expect(first.apiVersion).toBe('v1');
    expect(first.records).toHaveLength(2);
    expect(first.records.every((record) => record.reviewStatus === 'reviewed' && record.provenance === 'official')).toBe(true);
    expect(first.page.totalRecords).toBeGreaterThan(first.records.length);
    expect(first.page.nextCursor).toBeTruthy();

    const secondResponse = await authorizedRequest(`http://localhost/api/v1/compatibility/intelligence?limit=2&cursor=${encodeURIComponent(first.page.nextCursor!)}`);
    const second = parseResponse(await secondResponse.json());
    expect(second.dataVersion).toBe(first.dataVersion);
    expect(second.records).toHaveLength(2);
    expect(second.records.map((record) => record.changeId)).not.toEqual(first.records.map((record) => record.changeId));
    expect(new Set([...first.records, ...second.records].map((record) => record.changeId)).size).toBe(4);
  });

  it('binds cursors to provider filters and rejects malformed pagination input', async () => {
    const firstResponse = await authorizedRequest('http://localhost/api/v1/compatibility/intelligence?limit=1&provider=stripe');
    const first = parseResponse(await firstResponse.json());
    const wrongFilter = await authorizedRequest(`http://localhost/api/v1/compatibility/intelligence?provider=twilio&cursor=${encodeURIComponent(first.page.nextCursor!)}`);
    expect(wrongFilter.status).toBe(400);
    expect(((await wrongFilter.json()) as { code: string }).code).toBe('INVALID_CURSOR');

    const invalidLimit = await authorizedRequest('http://localhost/api/v1/compatibility/intelligence?limit=0');
    expect(invalidLimit.status).toBe(400);
    expect(((await invalidLimit.json()) as { code: string }).code).toBe('INVALID_LIMIT');
  });

  it('filters by provider and rejects repeated or unknown query parameters', async () => {
    const response = await authorizedRequest('http://localhost/api/v1/compatibility/intelligence?provider=twilio');
    const body = parseResponse(await response.json());
    expect(body.records.length).toBeGreaterThan(0);
    expect(body.records.every((record) => record.providerId === 'twilio')).toBe(true);

    const repeated = await authorizedRequest('http://localhost/api/v1/compatibility/intelligence?limit=2&limit=3');
    expect(repeated.status).toBe(400);
    expect(((await repeated.json()) as { code: string }).code).toBe('INVALID_QUERY');

    const unknown = await authorizedRequest('http://localhost/api/v1/compatibility/intelligence?format=yaml');
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as { code: string }).code).toBe('UNKNOWN_QUERY_PARAMETER');
  });
});

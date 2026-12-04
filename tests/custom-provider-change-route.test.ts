import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import fs from 'node:fs';
import path from 'node:path';
import { POST } from '../apps/web/src/app/api/internal/provider-changelog/route.js';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { createWorkerAuthHeaders } from '../apps/web/src/lib/server/worker-auth.js';

const TEST_DB_PATH = path.resolve('.tmp/custom-provider-change-route.db');
const ADMIN_TOKEN = 'local-test-owner-token-only';

describe('custom provider source administration boundary', () => {
  beforeEach(() => {
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('APIPROOF_DB_PATH', TEST_DB_PATH);
    vi.stubEnv('APIPROOF_PROVIDER_SOURCE_ADMIN_TOKEN', ADMIN_TOKEN);
    vi.stubEnv('APIPROOF_CUSTOM_PROVIDER_SOURCE_HOSTS', 'changes.example.test');
    vi.stubEnv('WORKER_AUTH_SECRET', 'worker-test-secret');
    vi.stubEnv('APIPROOF_LOCAL_SEED_PASSWORD', 'ephemeral-test-password-only');
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    initDatabase(TEST_DB_PATH);
  });

  afterEach(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    vi.unstubAllEnvs();
  });

  const body = { action: 'register_custom_source', source: {
    id: 'custom-source-route-test', providerId: 'custom-route-test', sourceUrl: 'https://changes.example.test/changelog', sourceType: 'official-documentation',
  } };

  it('requires the separate owner source-admin token and accepts an allowlisted source', async () => {
    const response = await POST(new NextRequest('http://localhost/api/internal/provider-changelog', {
      method: 'POST', headers: { 'x-provider-source-admin-token': ADMIN_TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    expect(response.status).toBe(201);
    expect(await getDatabase().queryOne<{ id: string; adapter_id: string }>('SELECT id, adapter_id FROM provider_change_sources WHERE id = ?', [body.source.id]))
      .toEqual({ id: body.source.id, adapter_id: 'generic-official-source' });
  });

  it('does not allow the ordinary worker credential to register a custom source', async () => {
    const headers = createWorkerAuthHeaders({ secret: 'worker-test-secret', workerId: 'monitor-worker', method: 'POST', pathname: '/api/internal/provider-changelog' });
    const response = await POST(new NextRequest('http://localhost/api/internal/provider-changelog', {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    expect(response.status).toBe(403);
    expect(await getDatabase().queryOne('SELECT id FROM provider_change_sources WHERE id = ?', [body.source.id])).toBeFalsy();
  });

  it('rejects registration over GET even when the owner token is supplied', async () => {
    const response = await POST(new NextRequest('http://localhost/api/internal/provider-changelog', {
      method: 'GET', headers: { 'x-provider-source-admin-token': ADMIN_TOKEN },
    }));
    expect(response.status).toBe(405);
    expect(await getDatabase().queryOne('SELECT id FROM provider_change_sources WHERE id = ?', [body.source.id])).toBeFalsy();
  });

  it('requires the owner and worker signing credentials to be distinct', async () => {
    vi.stubEnv('APIPROOF_PROVIDER_SOURCE_ADMIN_TOKEN', 'worker-test-secret');
    const response = await POST(new NextRequest('http://localhost/api/internal/provider-changelog', {
      method: 'POST', headers: { 'x-provider-source-admin-token': 'worker-test-secret', 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    expect(response.status).toBe(401);
    expect(await getDatabase().queryOne('SELECT id FROM provider_change_sources WHERE id = ?', [body.source.id])).toBeFalsy();
  });

  it('rejects oversized administration request bodies before parsing', async () => {
    const response = await POST(new NextRequest('http://localhost/api/internal/provider-changelog', {
      method: 'POST', headers: { 'x-provider-source-admin-token': ADMIN_TOKEN, 'content-type': 'application/json', 'content-length': '9000' }, body: '{}',
    }));
    expect(response.status).toBe(413);
    expect(await getDatabase().queryOne('SELECT id FROM provider_change_sources WHERE id = ?', [body.source.id])).toBeFalsy();
  });

  it('rate limits valid owner operations even when the forwarded IP changes', async () => {
    let lastResponse: Response | undefined;
    for (let index = 0; index < 11; index += 1) {
      lastResponse = await POST(new NextRequest('http://localhost/api/internal/provider-changelog', {
        method: 'POST', headers: { 'x-provider-source-admin-token': ADMIN_TOKEN, 'content-type': 'application/json', 'x-forwarded-for': `8.8.8.${index + 1}` }, body: JSON.stringify({ action: 'register_custom_source', source: {} }),
      }));
    }
    expect(lastResponse?.status).toBe(429);
    expect(lastResponse?.headers.get('retry-after')).toBeTruthy();
  });
});

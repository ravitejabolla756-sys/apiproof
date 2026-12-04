import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { refreshAllProviderChangelogs, refreshCustomProviderSource, registerCustomProviderChangeSource } from '../apps/web/src/lib/server/provider-change-monitor.js';
import { getProviderSourceHealth } from '../apps/web/src/lib/server/provider-source-health.js';

const TEST_DB_PATH = path.resolve('.tmp/test-custom-provider-change-monitor.db');
const resolvePublicHost = async (_hostname: string, _options: { all: true; verbatim: true }): Promise<readonly { address: string }[]> => [{ address: '93.184.216.34' }];
const previousCustomSourceHosts = process.env.APIPROOF_CUSTOM_PROVIDER_SOURCE_HOSTS;

describe('registered custom provider change sources', () => {
  beforeEach(() => {
    process.env.APIPROOF_DB_PATH = TEST_DB_PATH;
    process.env.APIPROOF_CUSTOM_PROVIDER_SOURCE_HOSTS = 'changes.example.test';
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    initDatabase(TEST_DB_PATH);
  });

  afterEach(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    delete process.env.APIPROOF_DB_PATH;
    if (previousCustomSourceHosts === undefined) delete process.env.APIPROOF_CUSTOM_PROVIDER_SOURCE_HOSTS;
    else process.env.APIPROOF_CUSTOM_PROVIDER_SOURCE_HOSTS = previousCustomSourceHosts;
  });
  it('registers and refreshes multiple custom sources by source identity without triggering provider-wide effects', async () => {
    const sourceA = { id: 'custom-source-acme-api', providerId: 'custom-acme', sourceUrl: 'https://changes.example.test/api', sourceType: 'official-documentation' as const };
    const sourceB = { id: 'custom-source-acme-sdk', providerId: 'custom-acme', sourceUrl: 'https://changes.example.test/sdk', sourceType: 'official-changelog' as const };
    await registerCustomProviderChangeSource(sourceA, new Date('2027-01-01T00:00:00.000Z'));
    await registerCustomProviderChangeSource(sourceB, new Date('2027-01-01T00:00:00.000Z'));

    let apiBody = '<p>stable documentation</p>';
    const sdkBody = '<p>stable changelog</p>';
    const fetchImpl = async (input: Parameters<typeof fetch>[0]): Promise<Response> => new Response(
      input.toString().endsWith('/api') ? apiBody : sdkBody,
      { status: 200, headers: { 'content-type': 'text/html' } },
    );
    const options = { fetchImpl, resolveHost: resolvePublicHost, now: () => new Date('2027-01-01T00:00:00.000Z') };
    expect(await refreshCustomProviderSource(sourceA.id, options)).toMatchObject({ sourceId: sourceA.id, status: 'baseline' });
    expect(await refreshCustomProviderSource(sourceB.id, options)).toMatchObject({ sourceId: sourceB.id, status: 'baseline' });
    apiBody = '<p>2027-01-01 endpoint <code>/v1/widgets</code> removed</p>';
    const changed = await refreshCustomProviderSource(sourceA.id, options);
    expect(changed).toMatchObject({ sourceId: sourceA.id, status: 'changed', parserStatus: 'structured' });

    const entries = await getDatabase().query<{ source_id: string }>('SELECT source_id FROM provider_changelog_entries ORDER BY source_id');
    expect(entries.map((entry) => entry.source_id)).toContain(sourceA.id);
    expect(entries.map((entry) => entry.source_id)).toContain(sourceB.id);
    expect(await getDatabase().queryOne<{ status: string; workspace_id: string | null }>(
      'SELECT status, workspace_id FROM provider_rule_candidates WHERE provider_id = ?', ['custom-acme'],
    )).toEqual({ status: 'needs_review', workspace_id: null });
    expect(await getDatabase().query('SELECT id FROM provider_rescan_jobs')).toHaveLength(0);
    expect(await getDatabase().query('SELECT id FROM repository_rescan_jobs')).toHaveLength(0);
    expect(await getDatabase().query('SELECT id FROM slack_notification_deliveries')).toHaveLength(0);
  });

  it('admits custom hosts only from the deployment allowlist and fails before network access', async () => {
    let fetchCount = 0;
    let dnsCount = 0;
    await expect(registerCustomProviderChangeSource({
      id: 'custom-source-untrusted', providerId: 'custom-untrusted', sourceUrl: 'https://untrusted.example.test/changelog', sourceType: 'official-changelog',
    })).rejects.toThrow('CUSTOM_SOURCE_HOST_NOT_ALLOWLISTED');
    const result = await refreshAllProviderChangelogs({
      fetchImpl: async () => { fetchCount += 1; return new Response('unused', { status: 200 }); },
      resolveHost: async () => { dnsCount += 1; return [{ address: '93.184.216.34' }]; },
    });
    expect(result.some((item) => item.sourceId === 'custom-source-untrusted')).toBe(false);
    expect(fetchCount).toBe(19);
    expect(dnsCount).toBe(19);
  });

  it('schedules custom sources independently by ID and reports each source health', async () => {
    const now = new Date('2027-01-01T00:00:00.000Z');
    const dueSource = { id: 'custom-source-schedule-due', providerId: 'custom-scheduler', sourceUrl: 'https://changes.example.test/due', sourceType: 'official-changelog' as const };
    const disabledSource = { id: 'custom-source-schedule-disabled', providerId: 'custom-scheduler', sourceUrl: 'https://changes.example.test/disabled', sourceType: 'official-changelog' as const };
    const laterSource = { id: 'custom-source-schedule-later', providerId: 'custom-scheduler', sourceUrl: 'https://changes.example.test/later', sourceType: 'official-changelog' as const };
    for (const source of [dueSource, disabledSource, laterSource]) await registerCustomProviderChangeSource(source, now);
    await getDatabase().execute('UPDATE provider_change_sources SET enabled = 0 WHERE id = ?', [disabledSource.id]);
    await getDatabase().execute('UPDATE provider_change_sources SET next_attempt_at = ? WHERE id = ?', ['2027-01-01T07:00:00.000Z', laterSource.id]);
    const fetched: string[] = [];
    const results = await refreshAllProviderChangelogs({
      fetchImpl: async (input) => { fetched.push(input.toString()); return new Response('stable', { status: 200, headers: { 'content-type': 'text/plain' } }); },
      resolveHost: resolvePublicHost,
      now: () => now,
    });
    expect(results.find((item) => item.sourceId === dueSource.id)?.status).toBe('baseline');
    expect(results.find((item) => item.sourceId === disabledSource.id)).toMatchObject({ status: 'skipped', skipReason: 'disabled' });
    expect(results.find((item) => item.sourceId === laterSource.id)).toMatchObject({ status: 'skipped', skipReason: 'not_due' });
    expect(fetched.filter((url) => url.includes('changes.example.test'))).toEqual([dueSource.sourceUrl]);
    const health = await getProviderSourceHealth(now);
    expect(health.find((item) => item.sourceId === dueSource.id)).toMatchObject({ status: 'healthy', parserStatus: 'review-only' });
    expect(health.find((item) => item.sourceId === disabledSource.id)?.status).toBe('disabled');
  });


});

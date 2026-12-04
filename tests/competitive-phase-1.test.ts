import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { buildPriorityProviderCoverage, PRIORITY_PROVIDER_IDS } from '../apps/web/src/lib/server/provider-coverage-priority.js';
import { getProviderDeprecationCalendar } from '../apps/web/src/lib/server/provider-deprecation-calendar.js';
import { evaluateFindingSuppression } from '../apps/web/src/lib/server/finding-suppression-policy.js';
import { evaluatePullRequestCompatibilityAdvisory } from '../apps/web/src/lib/server/github-pr-compatibility.js';
import { calculateProviderRiskScore } from '../apps/web/src/lib/server/provider-risk-score.js';
import { refreshProviderChangelog } from '../apps/web/src/lib/server/provider-change-monitor.js';
import { getProviderSourceHealth } from '../apps/web/src/lib/server/provider-source-health.js';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';

const DB_PATH = path.resolve('.tmp/competitive-phase-1.db');

describe('competitive phase 1 contracts', () => {
  beforeEach(() => {
    process.env.NODE_ENV = 'test';
    process.env.APIPROOF_SKIP_DEFAULT_SEED = 'true';
    process.env.APIPROOF_DB_PATH = DB_PATH;
    if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
    initDatabase(DB_PATH);
  });

  afterEach(() => {
    closeDatabase();
    if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
    delete process.env.APIPROOF_DB_PATH;
    delete process.env.APIPROOF_SKIP_DEFAULT_SEED;
  });

  it('projects dated provider evidence into a review-aware calendar without inventing dates', async () => {
    const now = '2026-12-01T00:00:00.000Z';
    await getDatabase().execute(`
      INSERT INTO provider_change_sources (id, provider_id, source_url, source_type, adapter_id, created_at, updated_at)
      VALUES ('source-openai', 'openai', 'https://official.example/openai', 'deprecation-notice', 'openai', ?, ?)
    `, [now, now]);
    await getDatabase().execute(`
      INSERT INTO provider_changelog_entries (id, source_id, provider_id, entry_key, title, description, source_locator, source_url, published_at, effective_at, content_hash, evidence_json, first_seen_at, last_seen_at)
      VALUES ('entry-openai', 'source-openai', 'openai', 'retirement', 'Old model retires', 'Official retirement', 'section:model', 'https://official.example/openai', '2026-11-01', '2026-11-30', 'hash', ?, ?, ?)
    `, [JSON.stringify({ parserStatus: 'structured' }), now, now]);
    await getDatabase().execute(`
      INSERT INTO provider_rule_candidates (id, changelog_entry_id, provider_id, candidate_fingerprint, status, severity, payload_json, created_at, updated_at)
      VALUES ('candidate-openai', 'entry-openai', 'openai', 'fingerprint', 'needs_review', 'high', ?, ?, ?)
    `, [JSON.stringify({ removalAt: '2026-11-30' }), now, now]);
    const calendar = await getProviderDeprecationCalendar({ now: new Date(now) });
    expect(calendar).toEqual([expect.objectContaining({ providerId: 'openai', effectiveAt: '2026-11-30', state: 'overdue', reviewStatus: 'needs_review', parserStatus: 'structured' })]);
  });

  it('persists structured publication and effective dates during source refresh', async () => {
    let body = '<table><tr><th>Model</th><th>Shutdown date</th><th>Replacement</th></tr><tr><td><code>old-model</code></td><td>2027-01-01</td><td><code>new-model</code></td></tr></table>';
    const fetchImpl = async (): Promise<Response> => new Response(body, { status: 200, headers: { 'content-type': 'text/html' } });
    const resolveHost = async (): Promise<readonly { address: string }[]> => [{ address: '93.184.216.34' }];
    await refreshProviderChangelog('openai', { fetchImpl, resolveHost, now: () => new Date('2026-12-01T00:00:00.000Z') });
    body = '<table><tr><th>Model</th><th>Shutdown date</th><th>Replacement</th></tr><tr><td><code>old-model</code></td><td>2027-02-01</td><td><code>new-model</code></td></tr></table>';
    await refreshProviderChangelog('openai', { fetchImpl, resolveHost, now: () => new Date('2026-12-02T00:00:00.000Z') });
    const entry = await getDatabase().queryOne<{ published_at: string | null; effective_at: string | null; removal_at: string | null }>('SELECT published_at, effective_at, removal_at FROM provider_changelog_entries ORDER BY first_seen_at DESC LIMIT 1');
    expect(entry).toEqual({ published_at: null, effective_at: null, removal_at: '2027-02-01' });
  });

  it('keeps effective and removal dates distinct in the calendar projection', async () => {
    const now = '2026-12-01T00:00:00.000Z';
    await getDatabase().execute(`
      INSERT INTO provider_change_sources (id, provider_id, source_url, source_type, adapter_id, created_at, updated_at)
      VALUES ('source-calendar', 'openai', 'https://official.example/calendar', 'deprecation-notice', 'openai', ?, ?)
    `, [now, now]);
    await getDatabase().execute(`
      INSERT INTO provider_changelog_entries (id, source_id, provider_id, entry_key, title, description, source_locator, source_url, published_at, effective_at, removal_at, content_hash, evidence_json, first_seen_at, last_seen_at)
      VALUES ('entry-calendar', 'source-calendar', 'openai', 'calendar', 'Calendar dates', 'Separate dates', 'section:calendar', 'https://official.example/calendar', '2026-11-01', '2027-01-01', '2027-02-01', 'hash-calendar', ?, ?, ?)
    `, [JSON.stringify({ parserStatus: 'structured' }), now, now]);
    const calendar = await getProviderDeprecationCalendar({ now: new Date(now) });
    expect(calendar).toEqual([expect.objectContaining({ effectiveAt: '2027-01-01', removalAt: '2027-02-01', state: 'scheduled' })]);
  });

  it('does not fetch a source that has been explicitly disabled', async () => {
    const now = '2026-12-01T00:00:00.000Z';
    const first = await refreshProviderChangelog('stripe', {
      fetchImpl: async () => new Response('<p>baseline</p>', { status: 200, headers: { 'content-type': 'text/html' } }),
      resolveHost: async () => [{ address: '93.184.216.34' }],
      now: () => new Date(now),
    });
    expect(first.status).toBe('baseline');
    await getDatabase().execute("UPDATE provider_change_sources SET enabled = 0 WHERE provider_id = 'stripe'");
    const skipped = await refreshProviderChangelog('stripe', { fetchImpl: async () => { throw new Error('FETCH_MUST_NOT_RUN'); } });
    expect(skipped).toMatchObject({ status: 'skipped', skipReason: 'disabled' });
  });

  it('counts a successful 304 response as fresh monitoring evidence', async () => {
    let requestCount = 0;
    const fetchImpl = async (): Promise<Response> => {
      requestCount += 1;
      return requestCount === 1
        ? new Response('<p>baseline</p>', { status: 200, headers: { 'content-type': 'text/html', etag: 'v1' } })
        : new Response(null, { status: 304, headers: { etag: 'v1' } });
    };
    const resolveHost = async (): Promise<readonly { address: string }[]> => [{ address: '93.184.216.34' }];
    await refreshProviderChangelog('stripe', { fetchImpl, resolveHost, now: () => new Date('2026-12-01T00:00:00.000Z') });
    const unchanged = await refreshProviderChangelog('stripe', { fetchImpl, resolveHost, now: () => new Date('2026-12-01T01:00:00.000Z') });
    expect(unchanged.status).toBe('unchanged');
    const health = await getProviderSourceHealth(new Date('2026-12-01T01:00:00.000Z'));
    expect(health.find((entry) => entry.providerId === 'stripe')?.status).toBe('healthy');
  });

  it('reports selected provider coverage honestly instead of inferring compatibility from discovery', () => {
    const report = buildPriorityProviderCoverage({
      monitoredProviderIds: ['openai', 'stripe', 'github', 'supabase', 'twilio', 'slack', 'shopify', 'aws'],
      discoveryProviderIds: ['openai', 'anthropic', 'google-gemini', 'stripe'],
      reviewedProviderIds: ['openai', 'anthropic', 'stripe', 'github', 'supabase', 'twilio', 'slack', 'shopify', 'aws'],
      verifiedTemplateProviderIds: ['openai', 'stripe'],
    });
    expect(report).toHaveLength(PRIORITY_PROVIDER_IDS.length);
    expect(report.find((entry) => entry.providerId === 'openai')).toMatchObject({ status: 'covered', reviewedRuleCount: 1, verifiedTemplateCount: 1 });
    expect(report.find((entry) => entry.providerId === 'anthropic')).toMatchObject({ status: 'reviewed-only', monitored: false, discovery: true });
    expect(report.find((entry) => entry.providerId === 'google-gemini')).toMatchObject({ status: 'discovery-only' });
  });

  it('keeps risk scoring deterministic and explainable', () => {
    const score = calculateProviderRiskScore({ severity: 'high', confidence: 0.95, evidenceCoverage: 'complete', staticEvidence: true, effectiveAt: '2026-11-01', now: new Date('2026-12-01T00:00:00.000Z') });
    expect(score.band).toBe('high');
    expect(score.factors).toEqual(expect.arrayContaining(['severity:high', 'confidence:0.95', 'evidence:complete', 'sunset:overdue']));
    expect(calculateProviderRiskScore({ severity: 'high', confidence: 0.95, evidenceCoverage: 'complete', staticEvidence: true, effectiveAt: '2026-11-01', now: new Date('2026-12-01T00:00:00.000Z') })).toEqual(score);
  });

  it('requires tenant, role, reason and future expiry for suppression policy', () => {
    expect(evaluateFindingSuppression({ findingWorkspaceId: 'ws-a', requestedWorkspaceId: 'ws-b', actor: { userId: 'u', role: 'owner' }, reason: 'Reviewed exception', now: new Date('2026-12-01T00:00:00.000Z') })).toEqual({ allowed: false, code: 'WORKSPACE_MISMATCH' });
    expect(evaluateFindingSuppression({ findingWorkspaceId: 'ws-a', requestedWorkspaceId: 'ws-a', actor: { userId: 'u', role: 'member' }, reason: 'Reviewed exception', now: new Date('2026-12-01T00:00:00.000Z') })).toEqual({ allowed: false, code: 'ACTOR_NOT_AUTHORIZED' });
    expect(evaluateFindingSuppression({ findingWorkspaceId: 'ws-a', requestedWorkspaceId: 'ws-a', actor: { userId: 'u', role: 'owner' }, reason: 'Reviewed exception', expiresAt: '2026-12-31T00:00:00.000Z', now: new Date('2026-12-01T00:00:00.000Z') })).toEqual({ allowed: true, code: 'ALLOWED' });
  });

  it('keeps PR compatibility advisory disabled and write-free by default', () => {
    const input = { changedFiles: ['src/openai.ts'], findings: [{ findingId: 'f1', filePath: 'src/openai.ts', provider: 'openai', severity: 'high' as const, confidence: 0.9, evidenceCoverage: 'complete' as const, staticEvidence: true }] };
    expect(evaluatePullRequestCompatibilityAdvisory(input)).toEqual({ enabled: false, changedFindingIds: [], advisories: [], writesPerformed: false });
    const enabled = evaluatePullRequestCompatibilityAdvisory({ ...input, environment: { APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY: 'true' } });
    expect(enabled).toMatchObject({ enabled: true, changedFindingIds: ['f1'], writesPerformed: false });
    expect(enabled.advisories[0]?.riskScore).toBeGreaterThan(0);
  });
});

import { createHash } from 'node:crypto';
import { getDatabase } from './db/index.js';
import { type DedicatedProvider, type Tier1Provider } from './provider-changelog-adapters.js';
import { parseProviderChangelogSource, type ParserStatus, type StructuredChange } from './provider-change-parsing.js';
export type { ParserStatus, StructuredChange } from './provider-change-parsing.js';
import { fetchOfficialSource } from './provider-source-fetch.js';
import type { SourceFetchOptions, SourceRow } from './provider-source-fetch.js';
import { enqueueProviderChangeSlackNotifications } from './slack-provider-change-notifications.js';
import { enqueueProviderSourceChangeRescans, enqueueRepositoryProviderSourceChangeRescans } from './repository-rescan-worker.js';

const REFRESH_INTERVAL_MS = 6 * 60 * 60 * 1000;

export type ProviderChangeSource = {
  readonly id: string;
  readonly providerId: string;
  readonly displayName: string;
  readonly sourceUrl: string;
  readonly sourceType: 'official-changelog' | 'official-documentation' | 'release-notes' | 'deprecation-notice' | 'official-api-reference';
  readonly adapterId: Tier1Provider | DedicatedProvider | 'profiled-official-source' | 'generic-official-source';
};

/** The supported launch catalog is explicit: no provider is implied by discovery alone. */
export const PROVIDER_CHANGE_SOURCES: readonly ProviderChangeSource[] = [
  { id: 'stripe-changelog', providerId: 'stripe', displayName: 'Stripe', sourceUrl: 'https://stripe.com/docs/upgrades', sourceType: 'official-changelog', adapterId: 'stripe' },
  { id: 'twilio-changelog', providerId: 'twilio', displayName: 'Twilio', sourceUrl: 'https://www.twilio.com/en-us/changelog', sourceType: 'official-changelog', adapterId: 'twilio' },
  { id: 'openai-deprecations', providerId: 'openai', displayName: 'OpenAI', sourceUrl: 'https://developers.openai.com/api/docs/deprecations', sourceType: 'deprecation-notice', adapterId: 'openai' },
  { id: 'firebase-release-notes', providerId: 'firebase', displayName: 'Firebase', sourceUrl: 'https://firebase.google.com/support/release-notes/js', sourceType: 'release-notes', adapterId: 'firebase' },
  { id: 'github-api-versions', providerId: 'github', displayName: 'GitHub', sourceUrl: 'https://docs.github.com/en/rest/overview/api-versions', sourceType: 'official-documentation', adapterId: 'github' },
  { id: 'aws-breaking-changes', providerId: 'aws', displayName: 'AWS', sourceUrl: 'https://docs.aws.amazon.com/sdk-for-javascript/latest/developer-guide/breaking-changes.html', sourceType: 'official-documentation', adapterId: 'aws' },
  { id: 'google-cloud-release-notes', providerId: 'google-cloud', displayName: 'Google Cloud', sourceUrl: 'https://cloud.google.com/java/docs/release-notes', sourceType: 'release-notes', adapterId: 'google-cloud' },
  { id: 'slack-changelog', providerId: 'slack', displayName: 'Slack', sourceUrl: 'https://api.slack.com/changelog', sourceType: 'official-changelog', adapterId: 'slack' },
  { id: 'sendgrid-release-notes', providerId: 'sendgrid', displayName: 'SendGrid', sourceUrl: 'https://sendgrid.com/docs/release-notes/', sourceType: 'release-notes', adapterId: 'sendgrid' },
  { id: 'shopify-release-notes', providerId: 'shopify', displayName: 'Shopify', sourceUrl: 'https://shopify.dev/api/release-notes', sourceType: 'release-notes', adapterId: 'shopify' },
  { id: 'auth0-changelog', providerId: 'auth0', displayName: 'Auth0', sourceUrl: 'https://auth0.com/changelog', sourceType: 'official-changelog', adapterId: 'auth0' },
  { id: 'clerk-changelog', providerId: 'clerk', displayName: 'Clerk', sourceUrl: 'https://clerk.com/changelog', sourceType: 'official-changelog', adapterId: 'clerk' },
  { id: 'supabase-features', providerId: 'supabase', displayName: 'Supabase', sourceUrl: 'https://supabase.com/docs/guides/getting-started/features', sourceType: 'official-documentation', adapterId: 'supabase' },
  { id: 'vercel-changelog', providerId: 'vercel', displayName: 'Vercel', sourceUrl: 'https://vercel.com/changelog', sourceType: 'official-changelog', adapterId: 'vercel' },
  { id: 'cloudflare-release-notes', providerId: 'cloudflare', displayName: 'Cloudflare', sourceUrl: 'https://developers.cloudflare.com/api/release-notes/', sourceType: 'release-notes', adapterId: 'cloudflare' },
  { id: 'launchdarkly-api-changelog', providerId: 'launchdarkly', displayName: 'LaunchDarkly', sourceUrl: 'https://launchdarkly.com/api/changelog', sourceType: 'official-changelog', adapterId: 'launchdarkly' },
  { id: 'elevenlabs-api-reference', providerId: 'elevenlabs', displayName: 'ElevenLabs', sourceUrl: 'https://elevenlabs.io/docs/api-reference/overview', sourceType: 'official-api-reference', adapterId: 'elevenlabs' },
  { id: 'groq-api-docs', providerId: 'groq', displayName: 'Groq', sourceUrl: 'https://console.groq.com/docs/api', sourceType: 'official-api-reference', adapterId: 'groq' },
  { id: 'braintree-reference', providerId: 'braintree', displayName: 'Braintree', sourceUrl: 'https://developer.braintreepayments.com/reference/request', sourceType: 'official-api-reference', adapterId: 'braintree' },
];

const sourceByProvider = new Map(PROVIDER_CHANGE_SOURCES.map((source) => [source.providerId, source]));

export type ProviderChangelogRefreshResult = {
  providerId: string;
  sourceUrl: string;
  sourceId?: string;
  status: 'baseline' | 'unchanged' | 'changed' | 'failed' | 'skipped';
  entryId?: string;
  candidateId?: string;
  detectedChanges?: number;
  parserStatus?: 'structured' | 'review-only';
  rescansQueued?: number;
  repositoryRescansQueued?: number;
  errorCode?: string;
  skipReason?: 'not_due' | 'disabled';
  nextAttemptAt?: string;
};

export type ProviderChangelogRefreshOptions = SourceFetchOptions & { now?: () => Date };

export type CustomProviderChangeSourceInput = {
  id: string;
  providerId: string;
  sourceUrl: string;
  sourceType: ProviderChangeSource['sourceType'];
};

type CustomProviderSourceRow = SourceRow & {
  provider_id: string;
  source_url: string;
  source_type: ProviderChangeSource['sourceType'];
  adapter_id: string;
  next_attempt_at: string | null;
};

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function nextAttempt(now: Date): string {
  return new Date(now.getTime() + REFRESH_INTERVAL_MS).toISOString();
}

function sourceDescription(source: ProviderChangeSource, hash: string, first: boolean): string {
  return first
    ? `Initial official ${source.displayName} source snapshot recorded. No production rule was created.`
    : `The official ${source.displayName} source changed. The new document fingerprint is ${hash}. Human review is required before any compatibility rule can affect scans.`;
}

function payloadDate(payload: Record<string, unknown>, key: 'publishedAt' | 'effectiveAt' | 'removalAt'): string | null {
  const value = payload[key];
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

export function parseProviderChangelogBody(providerId: string, body: string): { changes: readonly StructuredChange[]; parserStatus: ParserStatus } {
  const source = sourceByProvider.get(providerId);
  if (!source) throw new Error(`UNKNOWN_PROVIDER_SOURCE:${providerId}`);
  return parseProviderChangelogSource(source, body);
}
function customSourceAllowedHosts(): Set<string> {
  return new Set((process.env.APIPROOF_CUSTOM_PROVIDER_SOURCE_HOSTS ?? '').split(',').map((host) => host.trim().toLowerCase()).filter(Boolean));
}

function parseCustomSourceUrl(sourceUrl: string): URL {
  if (sourceUrl.length > 2_048) throw new Error('CUSTOM_SOURCE_URL_INVALID');
  let url: URL;
  try { url = new URL(sourceUrl); } catch { throw new Error('CUSTOM_SOURCE_URL_INVALID'); }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.port || url.username || url.password || url.search || url.hash
    || !host || host.includes(':') || /^\d+(?:\.\d+){3}$/.test(host)
    || !customSourceAllowedHosts().has(host)) throw new Error('CUSTOM_SOURCE_HOST_NOT_ALLOWLISTED');
  return url;
}

/**
 * Registers an operator-approved public source. Custom URLs are never accepted
 * from ordinary workspace requests; their exact host must be deployment-
 * allowlisted. Generic candidates remain review-only and cannot enqueue scans.
 */
export async function registerCustomProviderChangeSource(input: CustomProviderChangeSourceInput, now = new Date()): Promise<void> {
  if (!/^custom-source-[a-z0-9](?:[a-z0-9-]{0,70}[a-z0-9])?$/.test(input.id)
    || !/^custom-[a-z0-9](?:[a-z0-9-]{0,70}[a-z0-9])?$/.test(input.providerId)
    || !['official-changelog', 'official-documentation', 'release-notes', 'deprecation-notice', 'official-api-reference'].includes(input.sourceType)) throw new Error('CUSTOM_SOURCE_IDENTITY_INVALID');
  parseCustomSourceUrl(input.sourceUrl);
  const db = getDatabase();
  const existing = await db.queryOne<{ id: string; provider_id: string; source_url: string; source_type: string; adapter_id: string }>(
    'SELECT id, provider_id, source_url, source_type, adapter_id FROM provider_change_sources WHERE id = ? OR source_url = ? LIMIT 1',
    [input.id, input.sourceUrl],
  );
  if (existing) {
    if (existing.id === input.id && existing.provider_id === input.providerId && existing.source_url === input.sourceUrl
      && existing.source_type === input.sourceType && existing.adapter_id === 'generic-official-source') return;
    throw new Error('CUSTOM_SOURCE_ID_OR_URL_ALREADY_REGISTERED');
  }
  const timestamp = now.toISOString();
  await db.execute(`INSERT INTO provider_change_sources
    (id, provider_id, source_url, source_type, adapter_id, enabled, created_at, updated_at, next_attempt_at)
    VALUES (?, ?, ?, ?, 'generic-official-source', 1, ?, ?, ?)`,
  [input.id, input.providerId, input.sourceUrl, input.sourceType, timestamp, timestamp, timestamp]);
}

async function ensureSource(source: ProviderChangeSource, now: string): Promise<SourceRow> {
  const db = getDatabase();
  await db.execute(`
    INSERT INTO provider_change_sources (id, provider_id, source_url, source_type, adapter_id, created_at, updated_at, next_attempt_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (source_url) DO NOTHING
  `, [source.id, source.providerId, source.sourceUrl, source.sourceType, source.adapterId, now, now, now]);
  const row = await db.queryOne<SourceRow>('SELECT id, enabled, content_hash, etag, last_modified FROM provider_change_sources WHERE source_url = ?', [source.sourceUrl]);
  if (!row) throw new Error('SOURCE_ROW_NOT_CREATED');
  return row;
}

export async function refreshProviderChangelog(providerId: string, options: ProviderChangelogRefreshOptions = {}): Promise<ProviderChangelogRefreshResult> {
  const source = sourceByProvider.get(providerId);
  if (!source) throw new Error(`UNKNOWN_PROVIDER_SOURCE:${providerId}`);
  return refreshSource(source, options, false);
}

function customSourceFromRow(row: CustomProviderSourceRow): ProviderChangeSource {
  if (row.adapter_id !== 'generic-official-source' || !row.id.startsWith('custom-source-') || !row.provider_id.startsWith('custom-')) {
    throw new Error('CUSTOM_SOURCE_REGISTRATION_INVALID');
  }
  parseCustomSourceUrl(row.source_url);
  return { id: row.id, providerId: row.provider_id, displayName: row.provider_id.slice('custom-'.length).replaceAll('-', ' '), sourceUrl: row.source_url,
    sourceType: row.source_type, adapterId: 'generic-official-source' };
}

export async function refreshCustomProviderSource(sourceId: string, options: ProviderChangelogRefreshOptions = {}): Promise<ProviderChangelogRefreshResult> {
  const row = await getDatabase().queryOne<CustomProviderSourceRow>(`SELECT id, provider_id, source_url, source_type, adapter_id, enabled,
    content_hash, etag, last_modified, next_attempt_at FROM provider_change_sources WHERE id = ?`, [sourceId]);
  if (!row) throw new Error('CUSTOM_SOURCE_NOT_FOUND');
  const source = customSourceFromRow(row);
  return refreshSource(source, options, true);
}

async function refreshCustomProviderSourceSafely(row: CustomProviderSourceRow, options: ProviderChangelogRefreshOptions): Promise<ProviderChangelogRefreshResult> {
  try {
    return await refreshCustomProviderSource(row.id, options);
  } catch (error) {
    const errorCode = error instanceof Error && /^[A-Z0-9_:-]+$/.test(error.message) ? error.message : 'CUSTOM_SOURCE_REFRESH_FAILED';
    return { providerId: row.provider_id, sourceId: row.id, sourceUrl: row.source_url, status: 'failed', errorCode };
  }
}

async function refreshSource(source: ProviderChangeSource, options: ProviderChangelogRefreshOptions, custom: boolean): Promise<ProviderChangelogRefreshResult> {
  const nowDate = options.now?.() ?? new Date();
  const now = nowDate.toISOString();
  const db = getDatabase();
  const row = custom
    ? await db.queryOne<SourceRow>('SELECT id, enabled, content_hash, etag, last_modified FROM provider_change_sources WHERE id = ?', [source.id])
    : await ensureSource(source, now);
  if (!row) throw new Error('SOURCE_ROW_NOT_CREATED');
  if (row.enabled === false || row.enabled === 0) {
    return { providerId: source.providerId, sourceUrl: source.sourceUrl, ...(custom ? { sourceId: source.id } : {}), status: 'skipped', skipReason: 'disabled' };
  }
  try {
    const fetched = await fetchOfficialSource(source, row, options);
    if (fetched.status === 304) {
      await db.execute('UPDATE provider_change_sources SET last_fetched_at = ?, last_success_at = ?, next_attempt_at = ?, updated_at = ?, last_error_code = NULL, last_error_at = NULL WHERE id = ?', [now, now, nextAttempt(nowDate), now, row.id]);
      return { providerId: source.providerId, sourceUrl: source.sourceUrl, ...(custom ? { sourceId: source.id } : {}), status: 'unchanged' };
    }
    const contentHash = sha256(fetched.body);
    const firstSnapshot = !row.content_hash;
    const changed = Boolean(row.content_hash && row.content_hash !== contentHash);
    let entryId: string | undefined;
    let candidateId: string | undefined;
    const entryIds: string[] = [];
    let rescansQueued = 0;
    let repositoryRescansQueued = 0;
    const parsed = parseProviderChangelogSource(source, fetched.body);
    const structuredChanges = parsed.changes;
    const parserStatus: ParserStatus = structuredChanges.length > 0 ? parsed.parserStatus : 'review-only';
    if (firstSnapshot || changed) {
      const changes = structuredChanges.length > 0 ? structuredChanges : [{
        key: 'official-document',
        title: `${source.displayName} official source snapshot`,
        description: sourceDescription(source, contentHash, firstSnapshot),
        sourceLocator: source.sourceUrl,
        payload: {
          changeId: `${source.providerId}-official-source-${contentHash.slice(0, 24)}`,
          title: `${source.displayName} official source update`,
          sourceTitle: `${source.displayName} official source`,
          description: sourceDescription(source, contentHash, false),
          sourceFacts: [`Official source changed at ${now}.`, `Content fingerprint: ${contentHash}.`],
          unknowns: ['Exact affected API surface requires human review.'],
          parserStatus,
          severity: 'high',
        },
      }];
      await db.transaction(async (tx) => {
        for (const change of changes) {
          const currentEntryId = `pce_${sha256(`${source.id}:${change.key}:${contentHash}`).slice(0, 32)}`;
          entryId ??= currentEntryId;
          entryIds.push(currentEntryId);
          await tx.execute(`
            INSERT INTO provider_changelog_entries (id, source_id, provider_id, entry_key, title, description, source_locator, source_url, published_at, effective_at, removal_at, content_hash, evidence_json, first_seen_at, last_seen_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT (source_id, entry_key, content_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at
          `, [currentEntryId, source.id, source.providerId, change.key, change.title, change.description, change.sourceLocator, source.sourceUrl, payloadDate(change.payload, 'publishedAt'), payloadDate(change.payload, 'effectiveAt'), payloadDate(change.payload, 'removalAt'), contentHash, JSON.stringify({ providerId: source.providerId, sourceUrl: source.sourceUrl, contentHash, fetchedAt: now, parser: source.adapterId, parserStatus }), now, now]);
          if (changed) {
            // Candidate fingerprints are globally unique in the database. Bind
            // the payload to its provider and authoritative source so two
            // independent providers cannot suppress one another merely because
            // their normalized change payloads happen to be identical.
            const fingerprint = sha256(JSON.stringify({
              providerId: source.providerId,
              sourceUrl: source.sourceUrl,
              payload: change.payload,
            }));
            // Older deployments fingerprinted only the normalized payload.
            // Keep those rows discoverable during the rollout so a source
            // refresh cannot create a duplicate candidate for an already
            // reviewed change. Scope the fallback by provider because the
            // legacy fingerprint was globally unique and could otherwise
            // suppress an unrelated provider's candidate.
            const legacyFingerprint = sha256(JSON.stringify(change.payload));
            const existingCandidate = await tx.queryOne<{ id: string }>(`
              SELECT id
              FROM provider_rule_candidates
              WHERE provider_id = ?
                AND candidate_fingerprint IN (?, ?)
              LIMIT 1
            `, [source.providerId, fingerprint, legacyFingerprint]);
            if (existingCandidate) {
              candidateId ??= existingCandidate.id;
              continue;
            }
            const currentCandidateId = `prc_${sha256(`${source.providerId}:${source.sourceUrl}:${change.key}:${contentHash}`).slice(0, 32)}`;
            candidateId ??= currentCandidateId;
            await tx.execute(`
              INSERT INTO provider_rule_candidates (id, changelog_entry_id, provider_id, candidate_fingerprint, status, severity, payload_json, created_at, updated_at)
              VALUES (?, ?, ?, ?, 'needs_review', 'high', ?, ?, ?)
              ON CONFLICT (candidate_fingerprint) DO NOTHING
            `, [currentCandidateId, currentEntryId, source.providerId, fingerprint, JSON.stringify(change.payload), now, now]);
          }
        }
        if (changed) {
          if (!custom) {
            await enqueueProviderChangeSlackNotifications(entryIds, tx);
            rescansQueued = await enqueueProviderSourceChangeRescans(tx, source.providerId, now);
            repositoryRescansQueued = await enqueueRepositoryProviderSourceChangeRescans(tx, source.providerId, now);
          }
        }
        await tx.execute('UPDATE provider_change_sources SET content_hash = ?, etag = ?, last_modified = ?, last_fetched_at = ?, last_success_at = ?, next_attempt_at = ?, failure_count = 0, last_error_code = NULL, last_error_at = NULL, updated_at = ? WHERE id = ?', [contentHash, fetched.etag, fetched.lastModified, now, now, nextAttempt(nowDate), now, row.id]);
      });
    } else {
      await db.execute('UPDATE provider_change_sources SET last_fetched_at = ?, last_success_at = ?, next_attempt_at = ?, failure_count = 0, last_error_code = NULL, last_error_at = NULL, updated_at = ? WHERE id = ?', [now, now, nextAttempt(nowDate), now, row.id]);
    }
    const result: ProviderChangelogRefreshResult = { providerId: source.providerId, sourceUrl: source.sourceUrl, ...(custom ? { sourceId: source.id } : {}), status: firstSnapshot ? 'baseline' : changed ? 'changed' : 'unchanged', detectedChanges: structuredChanges.length, parserStatus };
    if (entryId) result.entryId = entryId;
    if (candidateId) result.candidateId = candidateId;
    if (rescansQueued > 0) result.rescansQueued = rescansQueued;
    if (repositoryRescansQueued > 0) result.repositoryRescansQueued = repositoryRescansQueued;
    return result;
  } catch (error) {
    const errorCode = error instanceof Error && /^[A-Z0-9_:-]+$/.test(error.message) ? error.message : 'SOURCE_REFRESH_FAILED';
    await db.execute('UPDATE provider_change_sources SET last_fetched_at = ?, next_attempt_at = ?, failure_count = failure_count + 1, last_error_code = ?, last_error_at = ?, updated_at = ? WHERE id = ?', [now, nextAttempt(nowDate), errorCode, now, now, row.id]);
    return { providerId: source.providerId, sourceUrl: source.sourceUrl, ...(custom ? { sourceId: source.id } : {}), status: 'failed', errorCode };
  }
}

export async function refreshAllProviderChangelogs(options: ProviderChangelogRefreshOptions = {}): Promise<ProviderChangelogRefreshResult[]> {
  const results: ProviderChangelogRefreshResult[] = [];
  const queue = [...PROVIDER_CHANGE_SOURCES];
  const now = options.now?.() ?? new Date();
  const nowIso = now.toISOString();
  const sourceRows = await getDatabase().query<{ id: string; provider_id: string; source_url: string; source_type: ProviderChangeSource['sourceType']; adapter_id: string; enabled: number | boolean; next_attempt_at: string | null }>(
    'SELECT id, provider_id, source_url, source_type, adapter_id, enabled, next_attempt_at FROM provider_change_sources',
  );
  const sourceStateByProvider = new Map(sourceRows.map((row) => [row.provider_id, row]));
  const dueCatalog = queue.filter((source) => {
    const sourceState = sourceStateByProvider.get(source.providerId);
    if (sourceState && (sourceState.enabled === false || sourceState.enabled === 0)) {
      results.push({ providerId: source.providerId, sourceUrl: source.sourceUrl, status: 'skipped', skipReason: 'disabled' });
      return false;
    }
    const nextAttemptAt = sourceState?.next_attempt_at ?? null;
    if (!nextAttemptAt || nextAttemptAt <= nowIso) return true;
    results.push({ providerId: source.providerId, sourceUrl: source.sourceUrl, status: 'skipped', skipReason: 'not_due', nextAttemptAt });
    return false;
  });
  const dueCustom: CustomProviderSourceRow[] = [];
  for (const row of sourceRows.filter((source) => source.adapter_id === 'generic-official-source' && source.id.startsWith('custom-source-'))) {
    if (row.enabled === false || row.enabled === 0) {
      results.push({ providerId: row.provider_id, sourceId: row.id, sourceUrl: row.source_url, status: 'skipped', skipReason: 'disabled' });
    } else if (row.next_attempt_at && row.next_attempt_at > nowIso) {
      results.push({ providerId: row.provider_id, sourceId: row.id, sourceUrl: row.source_url, status: 'skipped', skipReason: 'not_due', nextAttemptAt: row.next_attempt_at });
    } else {
      dueCustom.push(row as CustomProviderSourceRow);
    }
  }
  const dueCount = dueCatalog.length + dueCustom.length;
  // SQLite is the local/test adapter and serializes writes; Postgres can use
  // bounded parallelism without turning one refresh into a lock storm.
  const concurrency = getDatabase().engine === 'sqlite' ? 1 : 3;
  const worker = async (): Promise<void> => {
    while (dueCatalog.length + dueCustom.length > 0) {
      const source = dueCatalog.shift();
      if (source) {
        results.push(await refreshProviderChangelog(source.providerId, options));
        continue;
      }
      const customSource = dueCustom.shift();
      if (customSource) results.push(await refreshCustomProviderSourceSafely(customSource, options));
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, dueCount) }, () => worker()));
  return results.sort((a, b) => (a.sourceId ?? a.providerId).localeCompare(b.sourceId ?? b.providerId, 'en'));
}

export function getProviderChangeSource(providerId: string): ProviderChangeSource | undefined {
  return sourceByProvider.get(providerId);
}

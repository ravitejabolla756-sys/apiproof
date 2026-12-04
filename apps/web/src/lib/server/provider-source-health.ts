import { getDatabase } from './db/index.js';
import { PROVIDER_CHANGE_SOURCES } from './provider-change-monitor.js';

const SOURCE_FRESHNESS_WINDOW_MS = 6 * 60 * 60 * 1000;

export type ProviderSourceHealth = {
  providerId: string;
  sourceId?: string;
  sourceUrl: string;
  sourceType: string;
  adapterId: string;
  enabled: boolean;
  status: 'never-run' | 'healthy' | 'due' | 'failing' | 'disabled';
  lastFetchedAt: string | null;
  lastSuccessAt: string | null;
  nextAttemptAt: string | null;
  failureCount: number;
  lastErrorCode: string | null;
  parserStatus: 'structured' | 'review-only' | 'not-run';
};

type SourceHealthRow = {
  id: string;
  provider_id: string;
  source_url: string;
  source_type: ProviderSourceHealth['sourceType'];
  adapter_id: string;
  enabled: number | boolean;
  last_fetched_at: string | null;
  last_success_at: string | null;
  next_attempt_at: string | null;
  failure_count: number;
  last_error_code: string | null;
};

type ParserRow = { source_id: string; provider_id: string; evidence_json: string };

/** Returns operational source state without inferring scanner capability. */
export async function getProviderSourceHealth(now = new Date()): Promise<ProviderSourceHealth[]> {
  const rows = await getDatabase().query<SourceHealthRow>(`
    SELECT id, provider_id, source_url, source_type, adapter_id, enabled, last_fetched_at, last_success_at,
           next_attempt_at, failure_count, last_error_code
    FROM provider_change_sources
  `);
  const parserRows = await getDatabase().query<ParserRow>(`
    SELECT source_id, provider_id, evidence_json
    FROM provider_changelog_entries
    ORDER BY last_seen_at DESC
  `);
  const parserBySource = new Map<string, ProviderSourceHealth['parserStatus']>();
  const evidenceOnlyFallbackByProvider = new Map<string, ProviderSourceHealth['parserStatus']>();
  for (const row of parserRows) {
    try {
      const evidence = JSON.parse(row.evidence_json) as { parserStatus?: unknown };
      if (evidence.parserStatus === 'structured' || evidence.parserStatus === 'review-only') {
        // Monitor-produced entries are authoritative. Seeded official
        // candidates intentionally omit parserStatus because they are
        // evidence-only queue records, not proof that the source was parsed.
        if (!parserBySource.has(row.source_id)) parserBySource.set(row.source_id, evidence.parserStatus);
      } else if (!evidenceOnlyFallbackByProvider.has(row.provider_id)) {
        evidenceOnlyFallbackByProvider.set(row.provider_id, 'review-only');
      }
    } catch {
      if (!evidenceOnlyFallbackByProvider.has(row.provider_id)) evidenceOnlyFallbackByProvider.set(row.provider_id, 'review-only');
    }
  }
  const catalogIds = new Set(PROVIDER_CHANGE_SOURCES.map((source) => source.id));
  const customSources = rows.filter((row) => row.id.startsWith('custom-source-') && row.provider_id.startsWith('custom-') && row.adapter_id === 'generic-official-source')
    .map((row) => ({ id: row.id, providerId: row.provider_id, displayName: row.provider_id.slice('custom-'.length), sourceUrl: row.source_url,
      sourceType: row.source_type, adapterId: 'generic-official-source' as const }));
  const sourceDefinitions = [...PROVIDER_CHANGE_SOURCES, ...customSources];
  const bySource = new Map(rows.map((row) => [row.id, row]));
  return sourceDefinitions.map((source) => {
    const row = bySource.get(source.id);
    const enabled = row ? Boolean(row.enabled) : true;
    const lastSuccessTimestamp = row?.last_success_at ? Date.parse(row.last_success_at) : Number.NaN;
    const successIsFresh = Number.isFinite(lastSuccessTimestamp)
      && now.getTime() >= lastSuccessTimestamp
      && now.getTime() - lastSuccessTimestamp <= SOURCE_FRESHNESS_WINDOW_MS;
    const status: ProviderSourceHealth['status'] = !enabled
      ? 'disabled'
      : !row?.last_success_at
        ? 'never-run'
        : (row.failure_count ?? 0) > 0
          ? 'failing'
          : !successIsFresh || (row.next_attempt_at && row.next_attempt_at <= now.toISOString())
            ? 'due'
            : 'healthy';
    return {
      providerId: source.providerId,
      ...(!catalogIds.has(source.id) ? { sourceId: source.id } : {}),
      sourceUrl: source.sourceUrl,
      sourceType: source.sourceType,
      adapterId: source.adapterId,
      enabled,
      status,
      lastFetchedAt: row?.last_fetched_at ?? null,
      lastSuccessAt: row?.last_success_at ?? null,
      nextAttemptAt: row?.next_attempt_at ?? null,
      failureCount: row?.failure_count ?? 0,
      lastErrorCode: row?.last_error_code ?? null,
      parserStatus: parserBySource.get(source.id) ?? evidenceOnlyFallbackByProvider.get(source.providerId) ?? 'not-run',
    };
  });
}

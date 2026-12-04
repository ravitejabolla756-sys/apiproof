import { getDatabase } from './db/index.js';

export type DeprecationCalendarState = 'scheduled' | 'overdue' | 'undated';

export type ProviderDeprecationCalendarEntry = {
  entryId: string;
  candidateId: string | null;
  providerId: string;
  title: string;
  sourceUrl: string;
  publishedAt: string | null;
  effectiveAt: string | null;
  removalAt: string | null;
  state: DeprecationCalendarState;
  reviewStatus: 'needs_review' | 'approved' | 'rejected' | 'unknown';
  parserStatus: 'structured' | 'review-only' | 'unknown';
};

type CalendarRow = {
  entry_id: string;
  candidate_id: string | null;
  provider_id: string;
  title: string;
  source_url: string;
  published_at: string | null;
  effective_at: string | null;
  removal_at: string | null;
  candidate_status: string | null;
  payload_json: string | null;
  evidence_json: string;
};

function dateOrNull(value: unknown): string | null {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null;
}

function payloadDate(payload: string | null, ...keys: string[]): string | null {
  if (!payload) return null;
  try {
    const parsed = JSON.parse(payload) as Record<string, unknown>;
    for (const key of keys) {
      const date = dateOrNull(parsed[key]);
      if (date) return date;
    }
  } catch {
    // Malformed candidate payloads remain visible as undated review evidence.
  }
  return null;
}

function parserStatus(evidenceJson: string): ProviderDeprecationCalendarEntry['parserStatus'] {
  try {
    const parsed = JSON.parse(evidenceJson) as { parserStatus?: unknown };
    return parsed.parserStatus === 'structured' || parsed.parserStatus === 'review-only' ? parsed.parserStatus : 'unknown';
  } catch {
    return 'unknown';
  }
}

function reviewStatus(value: string | null): ProviderDeprecationCalendarEntry['reviewStatus'] {
  return value === 'needs_review' || value === 'approved' || value === 'rejected' ? value : 'unknown';
}

/**
 * Projects dates already captured by the provider monitor into a read-only
 * calendar. Missing dates are deliberately retained as undated evidence;
 * this function never infers a sunset date from prose or a provider name.
 */
export async function getProviderDeprecationCalendar(options: {
  now?: Date;
  providerId?: string;
  includeUndated?: boolean;
  limit?: number;
} = {}): Promise<ProviderDeprecationCalendarEntry[]> {
  const limit = Math.max(1, Math.min(options.limit ?? 200, 500));
  const rows = await getDatabase().query<CalendarRow>(`
    SELECT e.id AS entry_id, c.id AS candidate_id, e.provider_id, e.title, e.source_url,
           e.published_at, e.effective_at, e.removal_at, c.status AS candidate_status,
           c.payload_json, e.evidence_json
    FROM provider_changelog_entries e
    LEFT JOIN provider_rule_candidates c ON c.changelog_entry_id = e.id
    ${options.providerId ? 'WHERE e.provider_id = ?' : ''}
    ORDER BY COALESCE(e.effective_at, e.published_at, e.first_seen_at) ASC, e.id ASC
    LIMIT ${limit}
  `, options.providerId ? [options.providerId] : []);
  const now = options.now ?? new Date();
  const today = now.toISOString().slice(0, 10);
  return rows.flatMap((row) => {
    const publishedAt = dateOrNull(row.published_at) ?? payloadDate(row.payload_json, 'publishedAt');
    const effectiveAt = dateOrNull(row.effective_at) ?? payloadDate(row.payload_json, 'effectiveAt');
    const removalAt = dateOrNull(row.removal_at) ?? payloadDate(row.payload_json, 'removalAt');
    const reviewDate = effectiveAt ?? removalAt;
    if (!options.includeUndated && !reviewDate) return [];
    const state: DeprecationCalendarState = !reviewDate ? 'undated' : reviewDate < today ? 'overdue' : 'scheduled';
    return [{
      entryId: row.entry_id,
      candidateId: row.candidate_id,
      providerId: row.provider_id,
      title: row.title,
      sourceUrl: row.source_url,
      publishedAt,
      effectiveAt,
      removalAt,
      state,
      reviewStatus: reviewStatus(row.candidate_status),
      parserStatus: parserStatus(row.evidence_json),
    } satisfies ProviderDeprecationCalendarEntry];
  });
}

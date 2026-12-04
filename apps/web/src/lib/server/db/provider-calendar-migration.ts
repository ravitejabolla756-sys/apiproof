import type { DatabaseAdapter, Migration } from './types.js';

/** Adds separate removal-date evidence without rewriting migration 015. */
export const providerCalendarMigrations: Migration[] = [{
  id: '029',
  name: 'provider_calendar_removal_dates',
  async up(db: DatabaseAdapter): Promise<void> {
    if (db.engine === 'postgres') {
      await db.execute('ALTER TABLE provider_changelog_entries ADD COLUMN IF NOT EXISTS removal_at TEXT');
    } else {
      const columns = await db.query<{ name: string }>('PRAGMA table_info(provider_changelog_entries)');
      if (!columns.some((column) => column.name === 'removal_at')) {
        await db.execute('ALTER TABLE provider_changelog_entries ADD COLUMN removal_at TEXT');
      }
    }
    await db.execute('CREATE INDEX IF NOT EXISTS idx_provider_entries_calendar ON provider_changelog_entries(provider_id, effective_at, removal_at, first_seen_at)');
  },
}];

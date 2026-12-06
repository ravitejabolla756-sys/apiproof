import type { DatabaseAdapter, Migration } from './types.js';

// This is intentionally not registered until the 024-027 migration-history
// collision is reconciled with the owner-approved production database state.
export const emailVerificationMigrations: Migration[] = [{
  id: '024',
  name: 'email_verification_tokens_and_user_state',
  async up(db: DatabaseAdapter): Promise<void> {
    if (db.engine === 'postgres') {
      await db.execute('ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TEXT');
    } else {
      const columns = await db.query<{ name: string }>('PRAGMA table_info(users)');
      if (!columns.some((column) => column.name === 'email_verified_at')) {
        await db.execute('ALTER TABLE users ADD COLUMN email_verified_at TEXT');
      }
    }

    await db.execute(`
      CREATE TABLE IF NOT EXISTS email_verification_tokens (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        created_at TEXT NOT NULL
      )
    `);
    await db.execute('CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_user ON email_verification_tokens(user_id, created_at)');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_email_verification_tokens_expiry ON email_verification_tokens(expires_at, used_at)');

    if (db.engine === 'postgres') {
      await db.execute('ALTER TABLE email_verification_tokens ENABLE ROW LEVEL SECURITY');
      // PUBLIC always exists; provider-specific roles may not exist on plain PostgreSQL.
      await db.execute('REVOKE ALL ON TABLE email_verification_tokens FROM PUBLIC');
      const anonRole = await db.queryOne<{ rolname: string }>('SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ?', ['anon']);
      if (anonRole) {
        await db.execute('REVOKE ALL ON TABLE email_verification_tokens FROM anon');
      }
      const authenticatedRole = await db.queryOne<{ rolname: string }>('SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ?', ['authenticated']);
      if (authenticatedRole) {
        await db.execute('REVOKE ALL ON TABLE email_verification_tokens FROM authenticated');
      }
    }
  },
}];

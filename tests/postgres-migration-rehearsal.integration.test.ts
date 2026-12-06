import { describe, expect, it, vi } from 'vitest';
import { PostgresDatabaseAdapter } from '../apps/web/src/lib/server/db/postgres-adapter.js';
import { migrations, runMigrations } from '../apps/web/src/lib/server/db/migrator.js';
import { emailVerificationMigrations } from '../apps/web/src/lib/server/db/email-verification-migration.js';
import type { DatabaseAdapter } from '../apps/web/src/lib/server/db/types.js';
import { requireDisposablePostgresTarget } from './helpers/postgres-test-safety.js';

// This URL is distinct from the tenant/worker fixture service. Never fall back
// to the application database URL or the other integration suites' URL.
const adminUrl = requireDisposablePostgresTarget(
  process.env.TEST_POSTGRES_MIGRATION_URL,
  process.env.APIPROOF_ALLOW_DESTRUCTIVE_POSTGRES_TESTS,
);
const suite = adminUrl ? describe : describe.skip;

const protectedTables = [
  'google_oauth_states', 'google_oauth_accounts',
  'github_login_oauth_states', 'github_oauth_accounts',
  'workspace_member_revocation_requests', 'workspace_security_audit_events',
  'finding_risk_assessments', 'finding_suppressions', 'finding_triage_events',
];
const roleNames = ['anon', 'authenticated'];

async function assertFreshTarget(db: DatabaseAdapter): Promise<void> {
  const identity = await db.queryOne<{ database_name: string; database_role: string }>(
    'SELECT current_database() AS database_name, current_user AS database_role',
  );
  expect(identity).toEqual({ database_name: 'apiproof_security', database_role: 'postgres' });
  const objects = await db.query<{ relname: string }>(
    "SELECT c.relname FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public'",
  );
  expect(objects).toEqual([]);
  const roles = await db.query<{ rolname: string }>(
    "SELECT rolname FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated')",
  );
  expect(roles).toEqual([]);
}

async function assertProtected(db: DatabaseAdapter, tables: string[], withRoles: boolean): Promise<void> {
  for (const table of tables) {
    const info = await db.queryOne<{ relrowsecurity: boolean; exposed: boolean }>(
      `SELECT c.relrowsecurity, EXISTS (
         SELECT 1 FROM pg_catalog.aclexplode(COALESCE(c.relacl, pg_catalog.acldefault('r', c.relowner))) AS a
         WHERE a.grantee = 0 OR a.grantee IN (
           SELECT oid FROM pg_catalog.pg_roles WHERE rolname IN ('anon', 'authenticated')
         )
       ) AS exposed
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public' AND c.relname = ? AND c.relkind = 'r'`, [table],
    );
    expect(info, table).toEqual({ relrowsecurity: true, exposed: false });
    if (withRoles) {
      for (const role of roleNames) {
        const access = await db.queryOne<{ allowed: boolean }>(
          "SELECT has_table_privilege(?, ?, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER, MAINTAIN') AS allowed",
          [role, 'public.' + table],
        );
        expect(access, role + ':' + table).toEqual({ allowed: false });
      }
    }
  }
}

suite('PostgreSQL fresh application migration rehearsal', () => {
  it.each([false, true])('migrates with provider roles present=%s and preserves authorization', async (withRoles) => {
    const db = new PostgresDatabaseAdapter(adminUrl ?? '');
    const rollback = new Error('EXPECTED_REHEARSAL_ROLLBACK');
    vi.stubEnv('APIPROOF_SKIP_DEFAULT_SEED', 'true');
    try {
      await assertFreshTarget(db);
      // All DDL, roles and default grants are confined to one transaction.
      // A successful test deliberately rolls it back; no DROP of existing
      // objects or roles is needed. The real migrator runs on nested savepoints.
      await expect(db.transaction(async (tx) => {
        if (withRoles) {
          await tx.execute('CREATE ROLE anon NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
          await tx.execute('CREATE ROLE authenticated NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS');
          await tx.execute('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated');
        }
        await tx.execute('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO PUBLIC');
        const expected = migrations.map(({ id, name }) => ({ id, name }));
        expect(expected.map(m => m.id)).toEqual(expect.arrayContaining(['001', '022', '023', '027', '028', '029']));
        expect(new Set(expected.map(m => m.id)).size).toBe(expected.length);
        const first = await runMigrations(tx);
        expect(first.map(({ id, name }) => ({ id, name }))).toEqual(expected);
        const ledger = await tx.query<{ id: string; name: string }>('SELECT id, name FROM public._apiproof_migrations ORDER BY id');
        expect(ledger).toEqual([...expected].sort((a, b) => a.id.localeCompare(b.id)));
        expect(await runMigrations(tx)).toEqual([]);
        const fk = await tx.queryOne<{ present: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM pg_catalog.pg_constraint c
             JOIN pg_catalog.pg_attribute src ON src.attrelid = c.conrelid AND src.attname = 'repository_id'
             JOIN pg_catalog.pg_attribute dst ON dst.attrelid = c.confrelid AND dst.attname = 'id'
             WHERE c.contype = 'f' AND c.conrelid = 'public.github_scan_requests'::regclass
             AND c.confrelid = 'public.repositories'::regclass AND c.confdeltype = 'c'
             AND c.conkey = ARRAY[src.attnum] AND c.confkey = ARRAY[dst.attnum]
           ) AS present`,
        );
        expect(fk).toEqual({ present: true });
        for (const table of ['users', 'workspaces', 'repositories']) {
          // The table names above are fixed, not user input.
          expect(await tx.queryOne('SELECT COUNT(*)::int AS count FROM public.' + table)).toEqual({ count: 0 });
        }
        await assertProtected(tx, protectedTables, withRoles);
        // Exercise the currently unregistered migration body without inserting
        // its conflicting identity into the application ledger.
        expect(migrations.some(m => m.id === '024')).toBe(false);
        for (const migration of emailVerificationMigrations) await migration.up(tx);
        await assertProtected(tx, ['email_verification_tokens'], withRoles);
        expect(await tx.query('SELECT id, name FROM public._apiproof_migrations ORDER BY id')).toEqual(ledger);
        throw rollback;
      })).rejects.toBe(rollback);
      await assertFreshTarget(db);
    } finally {
      vi.unstubAllEnvs();
      await db.close();
    }
  });
});

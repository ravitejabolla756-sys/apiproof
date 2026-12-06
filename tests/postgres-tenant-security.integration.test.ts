import { readFile } from 'node:fs/promises';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { PostgresDatabaseAdapter } from '../apps/web/src/lib/server/db/postgres-adapter.js';
import { withPostgresTenantContext } from '../apps/web/src/lib/server/db/postgres-tenant-context.js';
import { requireDisposablePostgresTarget } from './helpers/postgres-test-safety.js';

const adminUrl = requireDisposablePostgresTarget(
  process.env.TEST_POSTGRES_ADMIN_URL,
  process.env.APIPROOF_ALLOW_DESTRUCTIVE_POSTGRES_TESTS,
);
const enabled = Boolean(adminUrl);
const suite = enabled ? describe : describe.skip;

const appRole = process.env.TEST_POSTGRES_APP_ROLE ?? 'apiproof_ci_app';
const appPassword = process.env.TEST_POSTGRES_APP_PASSWORD ?? 'apiproof-ci-app-password';
const migratorRole = process.env.TEST_POSTGRES_MIGRATOR_ROLE ?? 'apiproof_ci_migrator';
const migratorPassword = process.env.TEST_POSTGRES_MIGRATOR_PASSWORD ?? 'apiproof-ci-migrator-password';
const rolePattern = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;
const sqlLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

const appConnectionString = (base: string, role: string, password: string): string => {
  const url = new URL(base);
  url.username = role;
  url.password = password;
  return url.toString();
};

// The candidate owns its BEGIN/COMMIT. Pin it to one pool client so a failed
// statement cannot leave a pooled connection in an aborted transaction.
const applySecurityCandidate = async (client: PostgresDatabaseAdapter, sql: string): Promise<void> => {
  const connection = await client.getPool().connect();
  let discard = false;
  try {
    await connection.query(sql);
  } catch (error) {
    try {
      await connection.query('ROLLBACK');
    } catch (rollbackError) {
      discard = true;
      throw new AggregateError([error, rollbackError], 'POSTGRES_CANDIDATE_AND_ROLLBACK_FAILED', { cause: rollbackError });
    }
    throw error;
  } finally {
    connection.release(discard);
  }
};

const dropOwnedIfPresent = async (client: PostgresDatabaseAdapter, role: string): Promise<void> => {
  if (!rolePattern.test(role)) throw new Error('TEST_POSTGRES_ROLE_CONFIGURATION_INVALID');
  const existing = await client.query<{ rolname: string }>(
    'SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ?', [role.toLowerCase()],
  );
  if (existing.length > 0) await client.query(`DROP OWNED BY ${role}`);
};

const fixtureSchema = `
CREATE TABLE users (id text PRIMARY KEY, email text UNIQUE NOT NULL, password_hash text NOT NULL, name text NOT NULL, created_at text NOT NULL);
CREATE TABLE sessions (id text PRIMARY KEY, user_id text NOT NULL REFERENCES users(id), expires_at text NOT NULL, created_at text NOT NULL);
CREATE TABLE workspaces (id text PRIMARY KEY, name text NOT NULL, slug text UNIQUE NOT NULL, created_at text NOT NULL, updated_at text NOT NULL);
CREATE TABLE workspace_members (id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id), user_id text NOT NULL REFERENCES users(id), role text NOT NULL, created_at text NOT NULL, UNIQUE(workspace_id, user_id));
CREATE TABLE repositories (id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id), user_id text REFERENCES users(id), owner text NOT NULL, name text NOT NULL, full_name text NOT NULL, github_repository_id text NOT NULL, default_branch text NOT NULL, status text NOT NULL, origin text NOT NULL, lifecycle text NOT NULL, created_at text NOT NULL);
CREATE TABLE github_installations (id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id), installation_id text NOT NULL, account_login text NOT NULL, account_type text NOT NULL, status text NOT NULL, created_at text NOT NULL, updated_at text NOT NULL);
CREATE TABLE github_scan_requests (id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id), repository_id text NOT NULL REFERENCES repositories(id), commit_sha text NOT NULL, ref text NOT NULL, status text NOT NULL, created_at text NOT NULL);
CREATE TABLE scans (id text PRIMARY KEY, repository_id text NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, sha text NOT NULL, status text NOT NULL, provider text NOT NULL, started_at text NOT NULL);
CREATE TABLE findings (id text PRIMARY KEY, scan_id text NOT NULL REFERENCES scans(id) ON DELETE CASCADE, repository_id text NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, usage_id text NOT NULL, change_id text NOT NULL, provider text NOT NULL, title text NOT NULL, description text NOT NULL, severity text NOT NULL, confidence double precision NOT NULL, file_path text NOT NULL, line_number integer NOT NULL, symbol text NOT NULL, status text NOT NULL DEFAULT 'open', reason text NOT NULL, reason_codes text NOT NULL, evidence text NOT NULL, created_at text NOT NULL);
CREATE TABLE migrations (id text PRIMARY KEY, finding_id text NOT NULL REFERENCES findings(id) ON DELETE CASCADE, repository_id text NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, plan_id text NOT NULL, status text NOT NULL DEFAULT 'planned', plan_json text NOT NULL, created_at text NOT NULL);
CREATE TABLE pull_requests (id text PRIMARY KEY, migration_id text NOT NULL REFERENCES migrations(id) ON DELETE CASCADE, repository_id text NOT NULL REFERENCES repositories(id) ON DELETE CASCADE, number integer NOT NULL, title text NOT NULL, branch_name text NOT NULL, base_branch text NOT NULL, url text NOT NULL, state text NOT NULL DEFAULT 'draft', created_at text NOT NULL, UNIQUE(migration_id));
CREATE TABLE workspace_subscriptions (workspace_id text PRIMARY KEY REFERENCES workspaces(id), plan_id text NOT NULL, status text NOT NULL, current_period_start text NOT NULL, current_period_end text NOT NULL, created_at text NOT NULL, updated_at text NOT NULL);
CREATE TABLE workspace_usage (id text PRIMARY KEY, workspace_id text NOT NULL REFERENCES workspaces(id), metric text NOT NULL, period_start text NOT NULL, period_end text NOT NULL, count integer NOT NULL, created_at text NOT NULL, updated_at text NOT NULL);
CREATE TABLE _apiproof_migrations (id text PRIMARY KEY, name text NOT NULL, applied_at text NOT NULL);
`;

const seed = async (client: PostgresDatabaseAdapter): Promise<void> => {
  await client.query(`
    INSERT INTO users VALUES
      ('u-a', 'a@example.test', 'hash', 'A', now()::text),
      ('u-b', 'b@example.test', 'hash', 'B', now()::text);
    INSERT INTO sessions VALUES
      ('ses-a', 'u-a', (now() + interval '1 hour')::text, now()::text),
      ('ses-b', 'u-b', (now() + interval '1 hour')::text, now()::text);
    INSERT INTO workspaces VALUES
      ('w-a', 'A', 'workspace-a', now()::text, now()::text),
      ('w-b', 'B', 'workspace-b', now()::text, now()::text);
    INSERT INTO workspace_members VALUES
      ('m-a', 'w-a', 'u-a', 'owner', now()::text),
      ('m-b', 'w-b', 'u-b', 'owner', now()::text);
    INSERT INTO repositories VALUES
      ('r-a', 'w-a', 'u-a', 'owner', 'repo-a', 'owner/repo-a', 'gh-a', 'main', 'connected', 'connected', 'active', now()::text),
      ('r-b', 'w-b', 'u-b', 'owner', 'repo-b', 'owner/repo-b', 'gh-b', 'main', 'connected', 'connected', 'active', now()::text);
  `);
};

suite('PostgreSQL tenant security', () => {
  let admin: PostgresDatabaseAdapter;
  let app: PostgresDatabaseAdapter;
  let migrator: PostgresDatabaseAdapter;

  const createdRoles: string[] = [];
  let cleaned = false;
  const cleanup = async (): Promise<void> => {
    if (!admin || cleaned) return;
    cleaned = true;
    const errors: unknown[] = [];
    const attempt = async (action: () => Promise<unknown>): Promise<void> => {
      try { await action(); } catch (error) { errors.push(error); }
    };
    await attempt(async () => { await app?.close(); });
    await attempt(async () => { await migrator?.close(); });
    // DROP OWNED revokes grants even when the candidate schema never existed.
    for (const role of createdRoles) await attempt(() => dropOwnedIfPresent(admin, role));
    await attempt(() => admin.query(`DROP SCHEMA IF EXISTS apiproof_security CASCADE`));
    await attempt(() => admin.query(`DROP TABLE IF EXISTS workspace_usage, workspace_subscriptions, pull_requests, migrations, findings, scans, github_scan_requests, github_installations, repositories, workspace_members, sessions, workspaces, users, _apiproof_migrations CASCADE`));
    for (const role of createdRoles) await attempt(() => admin.query(`DROP ROLE IF EXISTS ${role}`));
    await attempt(() => admin.close());
    if (errors.length > 0) throw new AggregateError(errors, 'POSTGRES_FIXTURE_CLEANUP_FAILED');
  };

  beforeAll(async () => {
    if (!rolePattern.test(appRole) || !rolePattern.test(migratorRole) || appRole.toLowerCase() === migratorRole.toLowerCase()) {
      throw new Error('TEST_POSTGRES_ROLE_CONFIGURATION_INVALID');
    }
    admin = new PostgresDatabaseAdapter(adminUrl ?? '');
    try {
      await admin.query(`DROP SCHEMA IF EXISTS apiproof_security CASCADE`);
      await admin.query(`DROP TABLE IF EXISTS workspace_usage, workspace_subscriptions, pull_requests, migrations, findings, scans, github_scan_requests, github_installations, repositories, workspace_members, sessions, workspaces, users, _apiproof_migrations CASCADE`);
      await admin.query(`DROP ROLE IF EXISTS ${appRole}`);
      await admin.query(`DROP ROLE IF EXISTS ${migratorRole}`);
      await admin.query(`CREATE ROLE ${appRole} LOGIN PASSWORD ${sqlLiteral(appPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
      createdRoles.push(appRole);
      await admin.query(`CREATE ROLE ${migratorRole} LOGIN PASSWORD ${sqlLiteral(migratorPassword)} NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS`);
      createdRoles.push(migratorRole);
      await admin.query(fixtureSchema);
      await seed(admin);
      const migrationSql = await readFile(new URL('../docs/postgres-tenant-security-migration.sql', import.meta.url), 'utf8');
      await applySecurityCandidate(admin, migrationSql);
      await admin.query(`
        GRANT USAGE ON SCHEMA public, apiproof_security TO ${appRole};
        GRANT SELECT, INSERT, UPDATE, DELETE ON workspaces, workspace_members, repositories, github_installations, github_scan_requests, scans, findings, migrations, pull_requests, workspace_subscriptions, workspace_usage TO ${appRole};
        GRANT EXECUTE ON FUNCTION apiproof_security.has_workspace_membership() TO ${appRole};
        GRANT EXECUTE ON FUNCTION apiproof_security.has_explicit_membership(text, text) TO ${appRole};
        GRANT EXECUTE ON FUNCTION apiproof_security.has_session_membership(text, text, text) TO ${appRole};
        GRANT EXECUTE ON FUNCTION apiproof_security.has_repository_access(text) TO ${appRole};
        GRANT SELECT, INSERT ON _apiproof_migrations TO ${migratorRole};
      `);
      app = new PostgresDatabaseAdapter(appConnectionString(adminUrl ?? '', appRole, appPassword));
      migrator = new PostgresDatabaseAdapter(appConnectionString(adminUrl ?? '', migratorRole, migratorPassword));
    } catch (error) {
      try { await cleanup(); } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'POSTGRES_SETUP_AND_CLEANUP_FAILED', { cause: cleanupError });
      }
      throw error;
    }
  });

  afterAll(async () => { await cleanup(); });

  it('enforces the PG-01 relationships and rejects mismatched references', async () => {
    // Admin bypasses RLS: these assertions specifically exercise database integrity.
    const rollback = new Error('PG01_TEST_ROLLBACK');
    await expect(admin.transaction(async (tx) => {
      await tx.query(`INSERT INTO repositories
        SELECT 'r-pg01', workspace_id, user_id, owner, 'pg01', 'owner/pg01',
          'gh-pg01', default_branch, status, origin, lifecycle, created_at
        FROM repositories WHERE id = 'r-a'`);
      await tx.query(`INSERT INTO scans (id, repository_id, sha, status, provider, started_at) VALUES
        ('s-pg01-a', 'r-a', 'sha', 'done', 'openai', now()::text),
        ('s-pg01-b', 'r-b', 'sha', 'done', 'openai', now()::text),
        ('s-pg01-other', 'r-pg01', 'sha', 'done', 'openai', now()::text)`);
      const insertFinding = `INSERT INTO findings
        (id, scan_id, repository_id, usage_id, change_id, provider, title, description,
         severity, confidence, file_path, line_number, symbol, status, reason, reason_codes, evidence, created_at)
        VALUES (?, ?, ?, 'usage', 'change', 'openai', 'title', 'description', 'low', 1,
          'file.ts', 1, 'symbol', 'open', 'reason', '[]', '{}', now()::text)`;
      const insertMigration = `INSERT INTO migrations (id, finding_id, repository_id, plan_id, status, plan_json, created_at)
        VALUES (?, ?, ?, 'plan', 'planned', '{}', now()::text)`;
      const insertPr = `INSERT INTO pull_requests (id, migration_id, repository_id, number, title, branch_name, base_branch, url, state, created_at)
        VALUES (?, ?, ?, 1, 'title', 'branch', 'main', 'https://example.test/pr', 'draft', now()::text)`;
      for (const [suffix, repo] of [['a', 'r-a'], ['b', 'r-b'], ['other', 'r-pg01']]) {
        await tx.execute(insertFinding, [`f-pg01-${suffix}`, `s-pg01-${suffix}`, repo]);
        await tx.execute(insertMigration, [`m-pg01-${suffix}`, `f-pg01-${suffix}`, repo]);
      }
      await tx.execute(insertPr, ['pr-pg01-a', 'm-pg01-a', 'r-a']);
      const rejectsFk = async (sql: string, params: unknown[] = []) => {
        await expect(tx.transaction(inner => inner.execute(sql, params))).rejects.toMatchObject({ code: '23503' });
      };
      await rejectsFk(`INSERT INTO scans (id, repository_id, sha, status, provider, started_at)
        VALUES ('s-pg01-missing', 'missing-repo', 'sha', 'done', 'openai', now()::text)`);
      for (const suffix of ['b', 'other']) {
        await rejectsFk(insertFinding, [`f-pg01-bad-${suffix}`, `s-pg01-${suffix}`, 'r-a']);
        await rejectsFk(insertMigration, [`m-pg01-bad-${suffix}`, `f-pg01-${suffix}`, 'r-a']);
        await rejectsFk(insertPr, [`pr-pg01-bad-${suffix}`, `m-pg01-${suffix}`, 'r-a']);
        await rejectsFk(`UPDATE findings SET scan_id = ? WHERE id = 'f-pg01-a'`, [`s-pg01-${suffix}`]);
        await rejectsFk(`UPDATE migrations SET finding_id = ? WHERE id = 'm-pg01-a'`, [`f-pg01-${suffix}`]);
        await rejectsFk(`UPDATE pull_requests SET migration_id = ? WHERE id = 'pr-pg01-a'`, [`m-pg01-${suffix}`]);
      }
      await rejectsFk(`UPDATE findings SET repository_id = 'r-pg01' WHERE id = 'f-pg01-a'`);
      await rejectsFk(`UPDATE migrations SET repository_id = 'r-pg01' WHERE id = 'm-pg01-a'`);
      await rejectsFk(`UPDATE pull_requests SET repository_id = 'r-pg01' WHERE id = 'pr-pg01-a'`);
      await tx.execute(`DELETE FROM scans WHERE id = 's-pg01-a'`);
      expect(await tx.query(`SELECT id FROM pull_requests WHERE id = 'pr-pg01-a'`)).toEqual([]);
      // Roll back all test data, including the additional repository.
      throw rollback;
    })).rejects.toBe(rollback);
  });

  it('reruns the PG-01 constraint block and rejects a conflicting definition', async () => {
    const source = await readFile(new URL('../docs/postgres-tenant-security-migration.sql', import.meta.url), 'utf8');
    const block = source.match(/DO \$pg01\$[\s\S]*?END \$pg01\$;/)?.[0];
    expect(block).toBeDefined();
    if (!block) throw new Error('PG01_BLOCK_MISSING');
    await admin.query(block);
    await admin.query(block);
    await expect(admin.transaction(async tx => {
      await tx.query('ALTER TABLE public.pull_requests DROP CONSTRAINT apiproof_pull_requests_migration_repository_fk');
      await tx.query('ALTER TABLE public.pull_requests ADD CONSTRAINT apiproof_pull_requests_migration_repository_fk CHECK (true)');
      await tx.query(block);
    })).rejects.toThrow('PG01_CONFLICTING_CONSTRAINT');
  });

  it('reruns the entire security candidate and rejects conflicting policies without changing them', async () => {
    const source = await readFile(new URL('../docs/postgres-tenant-security-migration.sql', import.meta.url), 'utf8');
    expect(source).toContain('BEGIN;');
    await applySecurityCandidate(admin, source);
    await applySecurityCandidate(admin, source);
    const before = await admin.query(`SELECT polname, polcmd, polpermissive, polroles,
      pg_get_expr(polqual, polrelid) AS using_expr, pg_get_expr(polwithcheck, polrelid) AS check_expr
      FROM pg_catalog.pg_policy WHERE polrelid = 'public.scans'::regclass ORDER BY polname`);
    expect(before).toHaveLength(1);
    const conflict = (ddl: string) => source.replace('BEGIN;', `BEGIN;\n${ddl}`);
    for (const ddl of [
      `ALTER POLICY apiproof_scans_member ON public.scans TO ${appRole};`,
      'ALTER POLICY apiproof_scans_member ON public.scans USING (true);',
      'ALTER POLICY apiproof_scans_member ON public.scans WITH CHECK (true);',
      `DROP POLICY apiproof_scans_member ON public.scans;
       CREATE POLICY apiproof_scans_member ON public.scans AS RESTRICTIVE FOR ALL TO PUBLIC
       USING (apiproof_security.has_repository_access(repository_id))
       WITH CHECK (apiproof_security.has_repository_access(repository_id));`,
      `DROP POLICY apiproof_scans_member ON public.scans;
       CREATE POLICY apiproof_scans_member ON public.scans FOR SELECT TO PUBLIC
       USING (apiproof_security.has_repository_access(repository_id));`,
    ]) {
      await expect(applySecurityCandidate(admin, conflict(ddl))).rejects.toThrow('PG02_CONFLICTING_POLICY');
    }
    await expect(applySecurityCandidate(admin, conflict(
      'CREATE POLICY apiproof_pg02_unexpected ON public.scans FOR SELECT TO PUBLIC USING (true);',
    ))).rejects.toThrow('PG02_UNEXPECTED_POLICY');
    expect(await admin.query(`SELECT polname, polcmd, polpermissive, polroles,
      pg_get_expr(polqual, polrelid) AS using_expr, pg_get_expr(polwithcheck, polrelid) AS check_expr
      FROM pg_catalog.pg_policy WHERE polrelid = 'public.scans'::regclass ORDER BY polname`)).toEqual(before);
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', tx =>
      tx.query("SELECT id FROM repositories WHERE id = 'r-a'"), 'ses-a')).resolves.toEqual([{ id: 'r-a' }]);
  });

  it('rolls back failed candidate setup and tolerates an absent cleanup role', async () => {
    await expect(applySecurityCandidate(admin, `BEGIN;
      CREATE SCHEMA apiproof_pg03_partial_setup;
      SELECT 1 / 0;
      COMMIT;`)).rejects.toMatchObject({ code: '22012' });
    expect(await admin.query(`SELECT to_regnamespace('apiproof_pg03_partial_setup') IS NULL AS absent`))
      .toEqual([{ absent: true }]);
    const absentRole = 'apiproof_pg03_absent_role';
    expect(await admin.query('SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ?', [absentRole])).toEqual([]);
    await expect(dropOwnedIfPresent(admin, absentRole)).resolves.toBeUndefined();
    await expect(admin.query('SELECT 1 AS ok')).resolves.toEqual([{ ok: 1 }]);
  });

  it('allows an authorized tenant operation and denies cross-tenant reads', async () => {
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async (tx) => tx.query('SELECT id FROM repositories WHERE id = ?', ['r-a']), 'ses-a')).resolves.toEqual([{ id: 'r-a' }]);
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async (tx) => tx.query('SELECT id FROM repositories WHERE id = ?', ['r-b']), 'ses-a')).resolves.toEqual([]);
  });

  it('denies cross-tenant insert, update and delete operations', async () => {
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async (tx) => tx.execute(
      `INSERT INTO repositories (id, workspace_id, user_id, owner, name, full_name, github_repository_id, default_branch, status, origin, lifecycle, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ['r-cross', 'w-b', 'u-a', 'owner', 'cross', 'owner/cross', 'gh-cross', 'main', 'connected', 'connected', 'active', new Date().toISOString()],
    ), 'ses-a')).rejects.toBeTruthy();
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async (tx) => tx.execute(
      'UPDATE repositories SET name = ? WHERE id = ?', ['must-not-change', 'r-b'],
    ), 'ses-a')).resolves.toEqual({ changes: 0 });
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async (tx) => tx.execute(
      'DELETE FROM repositories WHERE id = ?', ['r-b'],
    ), 'ses-a')).resolves.toEqual({ changes: 0 });
    await expect(admin.query<{ name: string }>("SELECT name FROM repositories WHERE id = 'r-b'")).resolves.toEqual([{ name: 'repo-b' }]);
  });

  it('rejects missing membership before setting a tenant context', async () => {
    await expect(withPostgresTenantContext(app, 'u-a', 'w-b', async () => [], 'ses-a')).rejects.toMatchObject({ code: 'TENANT_MEMBERSHIP_REQUIRED' });
    await expect(app.query('SELECT id FROM repositories')).resolves.toEqual([]);
  });

  it('preserves isolation across pooled and concurrent transactions', async () => {
    const results = await Promise.all([
      withPostgresTenantContext(app, 'u-a', 'w-a', async (tx) => tx.query('SELECT id FROM repositories ORDER BY id'), 'ses-a'),
      withPostgresTenantContext(app, 'u-b', 'w-b', async (tx) => tx.query('SELECT id FROM repositories ORDER BY id'), 'ses-b'),
    ]);
    expect(results).toEqual([[{ id: 'r-a' }], [{ id: 'r-b' }]]);
    await expect(app.query('SELECT id FROM repositories ORDER BY id')).resolves.toEqual([]);
  });

  it('enforces workspace membership revocation on the next transaction', async () => {
    await admin.query(`DELETE FROM workspace_members WHERE workspace_id = 'w-a' AND user_id = 'u-a'`);
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async () => [], 'ses-a')).rejects.toMatchObject({ code: 'TENANT_MEMBERSHIP_REQUIRED' });
    await admin.query(`INSERT INTO workspace_members VALUES ('m-a', 'w-a', 'u-a', 'owner', now()::text)`);
  });

  it('rejects expired and deleted sessions before protected access', async () => {
    await admin.query(`INSERT INTO sessions VALUES ('ses-expired', 'u-a', (now() - interval '1 minute')::text, now()::text)`);
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async () => [], 'ses-expired')).rejects.toMatchObject({ code: 'TENANT_MEMBERSHIP_REQUIRED' });
    await admin.query(`DELETE FROM sessions WHERE id = 'ses-a'`);
    await expect(withPostgresTenantContext(app, 'u-a', 'w-a', async () => [], 'ses-a')).rejects.toMatchObject({ code: 'TENANT_MEMBERSHIP_REQUIRED' });
  });

  it('does not expose session identifiers or session rows to the application role', async () => {
    await expect(app.query('SELECT id, user_id, expires_at FROM sessions')).rejects.toBeTruthy();
    await expect(app.query(`SELECT apiproof_security.has_session_membership('ses-b', 'u-b', 'w-b') AS allowed`)).resolves.toEqual([{ allowed: true }]);
  });

  it('keeps application and migrator roles separate', async () => {
    await expect(app.execute('CREATE TABLE app_must_not_create (id text)')).rejects.toBeTruthy();
    await expect(app.execute("INSERT INTO _apiproof_migrations VALUES ('x', 'x', now()::text)")).rejects.toBeTruthy();
    await expect(migrator.query("INSERT INTO _apiproof_migrations VALUES ('ci', 'ci', now()::text)")).resolves.toBeTruthy();
    await expect(migrator.query('SELECT id FROM repositories')).rejects.toBeTruthy();
  });

  it('forces RLS on tenant-owned tables', async () => {
    const rows = await admin.query<{ relname: string; relforcerowsecurity: boolean }>(`SELECT c.relname, c.relforcerowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname IN ('workspaces', 'workspace_members', 'repositories', 'scans', 'findings', 'migrations', 'pull_requests') ORDER BY c.relname`);
    expect(rows).toHaveLength(7);
    expect(rows.every((row) => row.relforcerowsecurity)).toBe(true);
  });

  it('denies arbitrary app-role GUC spoofing and binds access to the verified session', async () => {
    await expect(app.transaction(async (tx) => {
      await tx.execute(`SELECT set_config('app.session_id', 'not-a-session', true), set_config('app.user_id', 'u-b', true), set_config('app.workspace_id', 'w-b', true)`);
      return tx.query('SELECT id FROM repositories ORDER BY id');
    })).resolves.toEqual([]);
    await expect(app.transaction(async (tx) => {
      await tx.execute(`SELECT set_config('app.session_id', 'ses-a', true), set_config('app.user_id', 'u-b', true), set_config('app.workspace_id', 'w-b', true)`);
      return tx.query('SELECT id FROM repositories ORDER BY id');
    })).resolves.toEqual([]);
  });
});

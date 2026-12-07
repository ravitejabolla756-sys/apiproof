import { describe, expect, it, vi } from 'vitest';
import { migrateProductionDatabase } from '../apps/web/src/instrumentation-node.js';
import { PostgresDatabaseAdapter } from '../apps/web/src/lib/server/db/postgres-adapter.js';
import { migrations, runMigrations } from '../apps/web/src/lib/server/db/migrator.js';
import { emailVerificationMigrations } from '../apps/web/src/lib/server/db/email-verification-migration.js';
import { googleOAuthMigrations } from '../apps/web/src/lib/server/db/google-oauth-migration.js';
import { githubLoginMigrations } from '../apps/web/src/lib/server/db/github-login-migration.js';
import type { DatabaseAdapter } from '../apps/web/src/lib/server/db/types.js';
import * as database from '../apps/web/src/lib/server/db/index.js';
import { processRepositoryRescans } from '../apps/web/src/lib/server/repository-rescan-worker.js';
import { processOneMigrationVerificationJob } from '../apps/web/src/lib/server/migration-verification-worker.js';
import { createVerificationLease, type VerificationJob } from '../apps/web/src/lib/server/verification-job-lease.js';
import {
  completeScanWorkerJob,
  lockScanWorkerJob,
  markScanWorkerJobFailed,
  revertScanWorkerJobToPending,
} from '../apps/web/src/lib/server/scan-worker-state.js';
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

  it('initializes verification tokens when a legacy codes table and verified column already exist', async () => {
    const db = new PostgresDatabaseAdapter(adminUrl ?? '');
    const rollback = new Error('EXPECTED_REHEARSAL_ROLLBACK');
    const verifiedAt = '2026-01-01T00:00:00.000Z';
    vi.stubEnv('APIPROOF_SKIP_DEFAULT_SEED', 'true');
    try {
      await assertFreshTarget(db);
      await expect(db.transaction(async (tx) => {
        await runMigrations(tx);
        const ledger = await tx.query('SELECT id, name FROM public._apiproof_migrations ORDER BY id');
        await tx.execute('ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TEXT');
        await tx.execute(`
          CREATE TABLE email_verification_codes (
            id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            code_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            attempts INTEGER NOT NULL DEFAULT 0,
            used_at TEXT,
            created_at TEXT NOT NULL
          )
        `);
        await tx.execute(`
          INSERT INTO users (id, email, password_hash, name, created_at, email_verified_at)
          VALUES ('email-fixture', 'email@example.test', 'synthetic', 'Email fixture', ?, ?)
        `, [verifiedAt, verifiedAt]);
        await tx.execute(`
          INSERT INTO email_verification_codes (id, user_id, code_hash, expires_at, created_at)
          VALUES ('legacy-code', 'email-fixture', 'fixture-digest', ?, ?)
        `, [verifiedAt, verifiedAt]);
        expect(await tx.queryOne("SELECT to_regclass('public.email_verification_tokens') IS NULL AS missing")).toEqual({ missing: true });

        const adapter = vi.spyOn(database, 'getDatabase').mockReturnValue(tx);
        try {
          await migrateProductionDatabase();
          await assertProtected(tx, ['email_verification_tokens'], false);
          await migrateProductionDatabase();
        } finally {
          adapter.mockRestore();
        }

        expect(await tx.queryOne("SELECT code_hash FROM email_verification_codes WHERE id = 'legacy-code'")).toEqual({ code_hash: 'fixture-digest' });
        expect(await tx.queryOne("SELECT email_verified_at FROM users WHERE id = 'email-fixture'")).toEqual({ email_verified_at: verifiedAt });
        expect(await tx.query('SELECT id, name FROM public._apiproof_migrations ORDER BY id')).toEqual(ledger);
        throw rollback;
      })).rejects.toBe(rollback);
      await assertFreshTarget(db);
    } finally {
      vi.unstubAllEnvs();
      await db.close();
    }
  });

  it('accepts scan writes only from the current unexpired claim', async () => {
    const db = new PostgresDatabaseAdapter(adminUrl ?? '');
    const rollback = new Error('EXPECTED_REHEARSAL_ROLLBACK');
    const original = {
      id: 'lease-request',
      repository_id: 'lease-repo',
      commit_sha: 'a'.repeat(40),
      attempt_count: 1,
      claimed_at: '2000-01-01T00:00:00.000Z',
    };
    vi.stubEnv('APIPROOF_SKIP_DEFAULT_SEED', 'true');
    try {
      await assertFreshTarget(db);
      await expect(db.transaction(async (tx) => {
        await runMigrations(tx);
        await tx.execute(`
          INSERT INTO workspaces (id, name, slug, created_at, updated_at)
          VALUES ('lease-ws', 'Lease fixture', 'lease-ws', ?, ?)
        `, [original.claimed_at, original.claimed_at]);
        await tx.execute(`
          INSERT INTO repositories (id, workspace_id, owner, name, full_name, github_repository_id, default_branch, created_at)
          VALUES (?, 'lease-ws', 'fixture', 'lease', 'fixture/lease', '1', 'main', ?)
        `, [original.repository_id, original.claimed_at]);
        await tx.execute(`
          INSERT INTO scans (id, repository_id, sha, status, provider, started_at)
          VALUES ('lease-scan', ?, ?, 'running', 'multi-provider', ?)
        `, [original.repository_id, original.commit_sha, original.claimed_at]);
        await tx.execute(`
          INSERT INTO github_scan_requests
            (id, workspace_id, repository_id, commit_sha, ref, status, created_at, attempt_count, claimed_at, lease_expires_at)
          VALUES (?, 'lease-ws', ?, ?, 'refs/heads/main', 'processing', ?, ?, ?, ?)
        `, [original.id, original.repository_id, original.commit_sha, original.claimed_at,
          original.attempt_count, original.claimed_at, '2000-01-01T00:10:00.000Z']);

        const expectRejected = async () => {
          expect(await lockScanWorkerJob(tx, original)).toBe(false);
          expect(await completeScanWorkerJob(tx, original)).toBe(false);
          expect(await revertScanWorkerJobToPending(tx, original)).toBe(false);
          expect(await markScanWorkerJobFailed(tx, original, 'GITHUB_NETWORK', 'Stale attempt', { scanId: 'lease-scan' })).toBe(false);
          expect(await tx.queryOne('SELECT status FROM scans WHERE id = ?', ['lease-scan'])).toEqual({ status: 'running' });
        };
        await expectRejected();
        const current = { ...original, claimed_at: new Date().toISOString(), attempt_count: 2 };
        await tx.execute(`
          UPDATE github_scan_requests SET attempt_count = ?, claimed_at = ?, lease_expires_at = ? WHERE id = ?
        `, [current.attempt_count, current.claimed_at, new Date(Date.now() + 60_000).toISOString(), current.id]);
        await expectRejected();

        // An existing completed baseline can be reused by both rescan queues.
        // Neither queue may clear the current scan's active claim.
        await tx.execute("UPDATE scans SET status = 'completed' WHERE id = 'lease-scan'");
        await tx.execute(`
          INSERT INTO repository_rescan_jobs (id, workspace_id, repository_id, reason, created_at, updated_at)
          VALUES ('lease-rescan', 'lease-ws', ?, 'provider_source_changed', ?, ?)
        `, [current.repository_id, current.claimed_at, current.claimed_at]);
        await tx.execute(`
          INSERT INTO provider_change_sources (id, provider_id, source_url, source_type, adapter_id, created_at, updated_at)
          VALUES ('lease-source', 'openai', 'https://provider.example.test/changes', 'official-changelog', 'openai', ?, ?)
        `, [current.claimed_at, current.claimed_at]);
        await tx.execute(`
          INSERT INTO provider_changelog_entries
            (id, source_id, provider_id, entry_key, title, description, source_locator, source_url, content_hash, evidence_json, first_seen_at, last_seen_at)
          VALUES ('lease-entry', 'lease-source', 'openai', 'fixture', 'Fixture', 'Fixture', 'item',
            'https://provider.example.test/changes', 'synthetic', '{}', ?, ?)
        `, [current.claimed_at, current.claimed_at]);
        await tx.execute(`
          INSERT INTO provider_rule_candidates (id, changelog_entry_id, provider_id, candidate_fingerprint, payload_json, created_at, updated_at)
          VALUES ('lease-rule', 'lease-entry', 'openai', 'synthetic', '{}', ?, ?)
        `, [current.claimed_at, current.claimed_at]);
        await tx.execute(`
          INSERT INTO provider_rescan_jobs (id, workspace_id, repository_id, rule_candidate_id, reason, created_at, updated_at)
          VALUES ('lease-provider-rescan', 'lease-ws', ?, 'lease-rule', 'new_rule_approved', ?, ?)
        `, [current.repository_id, current.claimed_at, current.claimed_at]);

        const adapter = vi.spyOn(database, 'getDatabase').mockReturnValue(tx);
        try {
          expect(await processRepositoryRescans({ batchSize: 1, includeScheduled: false }))
            .toMatchObject({ jobsQueued: 2, jobsFailed: 0, scanWorker: { jobsClaimed: 0 } });
        } finally {
          adapter.mockRestore();
        }
        expect(await tx.query(`
          SELECT status, scan_request_id FROM repository_rescan_jobs WHERE id = 'lease-rescan'
          UNION ALL SELECT status, scan_request_id FROM provider_rescan_jobs WHERE id = 'lease-provider-rescan'
        `)).toEqual(Array.from({ length: 2 }, () => ({ status: 'queued', scan_request_id: current.id })));
        expect(await lockScanWorkerJob(tx, current)).toBe(true);
        expect(await completeScanWorkerJob(tx, current)).toBe(true);
        expect(await completeScanWorkerJob(tx, current)).toBe(false);
        expect(await tx.queryOne('SELECT status, attempt_count FROM github_scan_requests WHERE id = ?', [current.id]))
          .toEqual({ status: 'completed', attempt_count: 2 });
        throw rollback;
      })).rejects.toBe(rollback);
      await assertFreshTarget(db);
    } finally {
      vi.unstubAllEnvs();
      await db.close();
    }
  });

  it('binds verification writes to the active job and requester on PostgreSQL', async () => {
    const db = new PostgresDatabaseAdapter(adminUrl ?? '');
    const rollback = new Error('EXPECTED_REHEARSAL_ROLLBACK');
    const now = new Date().toISOString();
    const freshLease = new Date(Date.now() + 5 * 60_000).toISOString();
    const job: VerificationJob = {
      id: 'verify-job', migration_id: 'verify-migration', workspace_id: 'verify-workspace', repository_id: 'verify-repo',
      requested_by: 'verify-user', baseline_sha: 'a'.repeat(40), attempt_count: 1, claimOwner: 'worker:original',
    };
    vi.stubEnv('APIPROOF_SKIP_DEFAULT_SEED', 'true');
    try {
      await assertFreshTarget(db);
      await expect(db.transaction(async (tx) => {
        await runMigrations(tx);
        await tx.execute("INSERT INTO users (id, email, password_hash, name, created_at) VALUES (?, 'verify@example.test', 'synthetic', 'Verifier', ?)", [job.requested_by, now]);
        await tx.execute("INSERT INTO workspaces (id, name, slug, created_at, updated_at) VALUES (?, 'Verifier fixture', 'verify-fixture', ?, ?)", [job.workspace_id, now, now]);
        await tx.execute("INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES ('verify-member', ?, ?, 'owner', ?)", [job.workspace_id, job.requested_by, now]);
        await tx.execute(`
          INSERT INTO repositories (id, workspace_id, owner, name, full_name, github_repository_id, default_branch, created_at)
          VALUES (?, ?, 'fixture', 'verification', 'fixture/verification', '1', 'main', ?)
        `, [job.repository_id, job.workspace_id, now]);
        await tx.execute("INSERT INTO scans (id, repository_id, sha, status, provider, started_at) VALUES ('verify-scan', ?, ?, 'completed', 'multi-provider', ?)", [job.repository_id, job.baseline_sha, now]);
        await tx.execute(`
          INSERT INTO findings (id, scan_id, repository_id, usage_id, change_id, provider, title, description,
            severity, confidence, file_path, line_number, symbol, reason, reason_codes, evidence, created_at)
          VALUES ('verify-finding', 'verify-scan', ?, 'usage', 'change', 'fixture', 'Fixture', 'Fixture',
            'high', 1, 'src/fixture.ts', 1, 'fixture', 'Fixture', '[]', '{}', ?)
        `, [job.repository_id, now]);
        await tx.execute(`
          INSERT INTO migrations (id, finding_id, repository_id, plan_id, plan_json, baseline_sha, created_at)
          VALUES (?, 'verify-finding', ?, 'plan', '{}', ?, ?)
        `, [job.migration_id, job.repository_id, job.baseline_sha, now]);
        await tx.execute(`
          INSERT INTO migration_verification_jobs (id, migration_id, workspace_id, repository_id, requested_by,
            baseline_sha, status, attempt_count, claimed_by, lease_expires_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'processing', ?, ?, ?, ?, ?)
        `, [job.id, job.migration_id, job.workspace_id, job.repository_id, job.requested_by,
          job.baseline_sha, job.attempt_count, job.claimOwner, freshLease, now, now]);

        const original = createVerificationLease(tx, job);
        const write = (db: DatabaseAdapter) => db.execute('UPDATE migrations SET patch_digest = ? WHERE id = ?', ['original', job.migration_id]);
        expect(await original.run(write)).toEqual({ changes: 1 });
        await tx.execute("UPDATE migration_verification_jobs SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", [job.id]);
        await expect(original.run(write)).rejects.toThrow('VERIFICATION_JOB_LEASE_LOST');

        const current = { ...job, claimOwner: 'worker:replacement' };
        await tx.execute('UPDATE migration_verification_jobs SET claimed_by = ?, lease_expires_at = ? WHERE id = ?', [current.claimOwner, freshLease, job.id]);
        await expect(original.run(write)).rejects.toThrow('VERIFICATION_JOB_LEASE_LOST');
        const lease = createVerificationLease(tx, current);
        await lease.assertActive();
        await tx.execute("DELETE FROM workspace_members WHERE id = 'verify-member'");
        await expect(lease.run(write)).rejects.toThrow('WORKSPACE_MEMBER_REVOKED');
        await tx.execute("UPDATE migration_verification_jobs SET attempt_count = 3, lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?", [job.id]);

        const adapter = vi.spyOn(database, 'getDatabase').mockReturnValue(tx);
        try {
          await expect(processOneMigrationVerificationJob('worker')).resolves.toBe(false);
        } finally {
          adapter.mockRestore();
        }
        expect(await tx.queryOne('SELECT status, error_category FROM migration_verification_jobs WHERE id = ?', [job.id]))
          .toEqual({ status: 'failed', error_category: 'WORKER_LEASE_EXPIRED' });
        expect(await tx.queryOne('SELECT status FROM migrations WHERE id = ?', [job.migration_id]))
          .toEqual({ status: 'verification_failed' });
        throw rollback;
      })).rejects.toBe(rollback);
      await assertFreshTarget(db);
    } finally {
      vi.unstubAllEnvs();
      await db.close();
    }
  });

  it('upgrades a synthetic 001–021 ledger with pre-existing OAuth tables', async () => {
    const db = new PostgresDatabaseAdapter(adminUrl ?? '');
    const rollback = new Error('EXPECTED_REHEARSAL_ROLLBACK');
    const recordedAt = '2026-01-01T00:00:00.000Z';
    const readLedger = (tx: DatabaseAdapter) => tx.query(
      'SELECT id, name, applied_at FROM public._apiproof_migrations ORDER BY id',
    );
    vi.stubEnv('APIPROOF_SKIP_DEFAULT_SEED', 'true');
    try {
      await assertFreshTarget(db);
      await expect(db.transaction(async (tx) => {
        // Build a synthetic prior state using the registered migration bodies.
        // This models the observed ledger shape, without asserting hosted schema parity.
        const historical = migrations.filter(migration => Number(migration.id) <= 21);
        expect(historical.map(m => m.id).sort()).toEqual(
          Array.from({ length: 21 }, (_, i) => String(i + 1).padStart(3, '0')),
        );
        for (const migration of historical) {
          await migration.up(tx);
          await tx.execute(
            'INSERT INTO public._apiproof_migrations (id, name, applied_at) VALUES (?, ?, ?)',
            [migration.id, migration.name, recordedAt],
          );
        }
        for (const migration of [...googleOAuthMigrations, ...githubLoginMigrations]) {
          await migration.up(tx);
        }
        await tx.execute(
          "INSERT INTO public.users (id, email, password_hash, name, created_at) VALUES ('upgrade-user', 'upgrade@example.test', 'synthetic', 'Upgrade fixture', ?)",
          [recordedAt],
        );
        await tx.execute(
          "INSERT INTO public.google_oauth_accounts (id, user_id, google_subject, google_email, created_at, updated_at) VALUES ('upgrade-google', 'upgrade-user', 'synthetic-subject', 'upgrade@example.test', ?, ?)",
          [recordedAt, recordedAt],
        );
        await tx.execute(
          "INSERT INTO public.github_oauth_accounts (id, user_id, github_subject, github_login, github_email, created_at, updated_at) VALUES ('upgrade-github', 'upgrade-user', 'synthetic-subject', 'fixture', 'upgrade@example.test', ?, ?)",
          [recordedAt, recordedAt],
        );
        const ledgerBefore = await readLedger(tx);

        // Remove a required column from the later OAuth migration's index.
        // Rebuild the fixture's precondition after asserting atomic rollback.
        await tx.execute('DROP INDEX public.idx_github_login_oauth_states_expiry');
        await tx.execute('ALTER TABLE public.github_login_oauth_states RENAME COLUMN expires_at TO fixture_missing_expiry');
        await expect(runMigrations(tx)).rejects.toMatchObject({ code: '42703' });
        expect(await readLedger(tx)).toEqual(ledgerBefore);
        expect(await tx.queryOne("SELECT to_regclass('public.finding_suppressions') IS NULL AS absent"))
          .toEqual({ absent: true });
        await tx.execute('ALTER TABLE public.github_login_oauth_states RENAME COLUMN fixture_missing_expiry TO expires_at');

        expect((await runMigrations(tx)).map(m => m.id)).toEqual(['022', '023', '027', '028', '029']);
        expect(await runMigrations(tx)).toEqual([]);
        expect((await readLedger(tx)).slice(0, 21)).toEqual(ledgerBefore);
        expect(await tx.queryOne("SELECT email FROM public.users WHERE id = 'upgrade-user'"))
          .toEqual({ email: 'upgrade@example.test' });
        expect(await tx.queryOne("SELECT user_id FROM public.google_oauth_accounts WHERE id = 'upgrade-google'"))
          .toEqual({ user_id: 'upgrade-user' });
        expect(await tx.queryOne("SELECT user_id FROM public.github_oauth_accounts WHERE id = 'upgrade-github'"))
          .toEqual({ user_id: 'upgrade-user' });
        await assertProtected(tx, protectedTables, false);
        throw rollback;
      })).rejects.toBe(rollback);
      await assertFreshTarget(db);
    } finally {
      vi.unstubAllEnvs();
      await db.close();
    }
  });
});

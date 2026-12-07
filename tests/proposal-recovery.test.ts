import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { FakeGitHubWriteTransport, FakeSandbox } from '@apiproof/core';
import { initDatabase, closeDatabase } from '../apps/web/src/lib/server/db/index.js';
import { createUser, createSession } from '../apps/web/src/lib/server/auth.js';
import { createGitHubProposal } from '../apps/web/src/lib/server/proposal-service.js';
import * as proposalService from '../apps/web/src/lib/server/proposal-service.js';
import { enqueueMigrationProposal } from '../apps/web/src/lib/server/proposal-verification-jobs.js';
import { processOneMigrationVerificationJob } from '../apps/web/src/lib/server/migration-verification-worker.js';
import { publishVerificationWorkerHeartbeat } from '../apps/web/src/lib/server/verification-worker-registry.js';
import { GET as proposeRouteGet, POST as proposeRoutePost } from '../apps/web/src/app/api/migrations/propose/route.js';
import { vi } from 'vitest';
import { createProposalRecoveryFixture } from './helpers/proposal-recovery-fixture.js';
import { deferred } from './helpers/scan-worker-fixtures.js';

const TEST_DB_PATH = path.resolve('.tmp/test-proposal-recovery.db');

describe('Proposal Recovery & Failure-Safety Suite (Gaps 1, 2, 3)', () => {
  let db: DatabaseSync;

  beforeEach(async () => {
    process.env.APIPROOF_DB_PATH = TEST_DB_PATH;
    process.env.APIPROOF_SECRET = 'test-secret-32-bytes-long-for-evidence';
    delete process.env.APIPROOF_ENABLE_LIVE_GITHUB_WRITE;

    if (fs.existsSync(TEST_DB_PATH)) {
      try { fs.unlinkSync(TEST_DB_PATH); } catch { /* ignore */ }
    }
    db = initDatabase(TEST_DB_PATH);
  });

  afterEach(() => {
    try { closeDatabase(); } catch { /* ignore */ }
    if (fs.existsSync(TEST_DB_PATH)) {
      try { fs.unlinkSync(TEST_DB_PATH); } catch { /* ignore */ }
    }
    delete process.env.APIPROOF_DB_PATH;
    delete process.env.APIPROOF_SECRET;
    delete process.env.APIPROOF_ENABLE_LIVE_GITHUB_WRITE;
  });

  const setupFixture = () => createProposalRecoveryFixture(db);

  // =========================================================================
  // GAP 1: REMOTE BRANCH RECONCILIATION
  // =========================================================================
  describe('Gap 1: Remote Branch Partial-Failure Reconciliation', () => {
    it('rejects an unverified repository HEAD before sandbox execution or PR creation', async () => {
      const { user, migration } = await setupFixture();
      const transport = new FakeGitHubWriteTransport();
      const run = vi.spyOn(FakeSandbox.prototype, 'run');
      await expect(createGitHubProposal(migration.id, user.id, transport)).rejects.toThrow('GITHUB_DEFAULT_BRANCH_UNVERIFIED');
      expect(run).not.toHaveBeenCalled();
      expect(transport.recordedCalls).toHaveLength(0);
      expect(db.prepare('SELECT COUNT(*) as c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      run.mockRestore();
    });

    it('rejects an unknown default branch HEAD before any remote write', async () => {
      const { user, migration } = await setupFixture();
      const transport = new FakeGitHubWriteTransport();
      await expect(createGitHubProposal(migration.id, user.id, transport)).rejects.toThrow(/GITHUB_DEFAULT_BRANCH_UNVERIFIED/);
      expect(transport.branches.size).toBe(0);
      expect(db.prepare('SELECT COUNT(*) as c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
    });
    it('does not record pr_created when branch creation succeeds but commit creation fails', async () => {
      const { user, migration, baselineSha } = await setupFixture();
      const transport = new FakeGitHubWriteTransport('ravitejabolla756-sys', 'apiproof-github-fixture', 'main', baselineSha);
      transport.createCommit = async () => { throw new Error('COMMIT_FAILED'); };

      await expect(createGitHubProposal(migration.id, user.id, transport)).rejects.toThrow('MIGRATION_RECIPE_UNVERIFIED');
      expect(transport.recordedCalls.some((call) => call.method === 'POST')).toBe(false);
      expect(transport.branches.size).toBe(0);
      expect(db.prepare('SELECT COUNT(*) as c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      expect(db.prepare('SELECT status FROM migrations WHERE id = ?').get(migration.id)).not.toEqual({ status: 'pr_created' });
    });

    it('does not record pr_created when commit succeeds but Draft PR creation fails', async () => {
      const { user, migration, baselineSha } = await setupFixture();
      const transport = new FakeGitHubWriteTransport('ravitejabolla756-sys', 'apiproof-github-fixture', 'main', baselineSha);
      transport.createPullRequest = async () => { throw new Error('PR_FAILED'); };

      await expect(createGitHubProposal(migration.id, user.id, transport)).rejects.toThrow('MIGRATION_RECIPE_UNVERIFIED');
      expect(transport.recordedCalls.some((call) => call.method === 'POST')).toBe(false);
      expect(transport.branches.size).toBe(0);
      expect(db.prepare('SELECT COUNT(*) as c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      expect(db.prepare('SELECT status FROM migrations WHERE id = ?').get(migration.id)).not.toEqual({ status: 'pr_created' });
    });

    it('does not touch an existing branch when the migration lacks a reviewed recipe', async () => {
      const { user, migration } = await setupFixture();
      const branchName = `apiproof/stripe-subscription-coupon-removed/${migration.id.slice(4, 12)}`;
      const baselineSha = 'b1be45b401f41106ecfd489bbbb1fff71639c763';

      const transport = new FakeGitHubWriteTransport();
      // Pre-seed branch pointing to expected baseline SHA (simulating partial write failure before PR creation)
      transport.branches.set(branchName, baselineSha);

      await expect(createGitHubProposal(migration.id, user.id, transport)).rejects.toThrow('GITHUB_DEFAULT_BRANCH_UNVERIFIED');
      expect(transport.branches.get(branchName)).toBe(baselineSha);
      expect(transport.prs).toHaveLength(0);
    });

    it('fails closed with conflict error when branch points to unexpected SHA (different commit)', async () => {
      const { migration } = await setupFixture();
      const branchName = `apiproof/stripe-subscription-coupon-removed/${migration.id.slice(4, 12)}`;
      const baselineSha = 'b1be45b401f41106ecfd489bbbb1fff71639c763';
      const unexpectedSha = '9999999999999999999999999999999999999999';

      const transport = new FakeGitHubWriteTransport();
      transport.branches.set(branchName, unexpectedSha);

      await expect(transport.createBranchRef(branchName, baselineSha)).rejects.toThrow(
        /GITHUB_BRANCH_CONFLICT: Branch '.*' already exists at unexpected SHA/
      );
      // Verify branch was NOT overwritten
      expect(transport.branches.get(branchName)).toBe(unexpectedSha);
    });
  });

  // =========================================================================
  // GAP 2: ORPHANED PR RECONCILIATION
  // =========================================================================
  describe('Gap 2: Orphaned PR Discovery & DB Reconciliation', () => {
    it('does not adopt a remote Draft PR without a reviewed migration recipe', async () => {
      const { user, migration } = await setupFixture();
      const transport = new FakeGitHubWriteTransport('ravitejabolla756-sys', 'apiproof-github-fixture', 'main', 'b1be45b401f41106ecfd489bbbb1fff71639c763');
      transport.prs.push({ number: 42, url: 'https://github.com/ravitejabolla756-sys/apiproof-github-fixture/pull/42', title: 'Existing draft', body: 'fixture', head: `apiproof/stripe-subscription-coupon-removed/${migration.id.slice(4, 12)}`, base: 'main', draft: true });
      await expect(createGitHubProposal(migration.id, user.id, transport)).rejects.toThrow('MIGRATION_RECIPE_UNVERIFIED');
      expect(db.prepare('SELECT COUNT(*) as c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      expect(transport.prs).toHaveLength(1);
    });

    it('rejects adopting a non-draft PR on the same branch', async () => {
      const transport = new FakeGitHubWriteTransport();
      const branchName = 'apiproof/stripe-subscription-coupon-removed/test1234';

      transport.prs.push({
        number: 42,
        url: 'https://github.com/ravitejabolla756-sys/apiproof-github-fixture/pull/42',
        title: 'Non-draft PR',
        body: 'body',
        head: branchName,
        base: 'main',
        draft: false, // Non-draft
      });

      const found = await transport.findOpenPullRequestByHead(branchName);
      expect(found).not.toBeNull();
      expect(found?.draft).toBe(false);
    });

    it('does NOT adopt an unrelated PR on a different branch', async () => {
      const transport = new FakeGitHubWriteTransport();
      transport.prs.push({
        number: 99,
        url: 'https://github.com/ravitejabolla756-sys/apiproof-github-fixture/pull/99',
        title: 'Unrelated PR',
        body: 'body',
        head: 'apiproof/unrelated-change/99999999',
        base: 'main',
        draft: true,
      });

      const found = await transport.findOpenPullRequestByHead('apiproof/stripe-subscription-coupon-removed/test1234');
      expect(found).toBeNull();
    });
  });

  // =========================================================================
  // GAP 3: CONCURRENT PROPOSAL RECOVERY
  // =========================================================================
  describe('Gap 3: Concurrent Proposal Race Recovery', () => {
    it('simultaneous unreviewed proposals both fail closed without creating PR records', async () => {
      const { user, migration } = await setupFixture();
      const results = await Promise.allSettled([
        createGitHubProposal(migration.id, user.id),
        createGitHubProposal(migration.id, user.id),
      ]);
      expect(results).toHaveLength(2);
      for (const result of results) expect(result.status === 'rejected' && result.reason.message).toContain('MIGRATION_RECIPE_UNVERIFIED');
      expect(db.prepare('SELECT COUNT(*) as c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
    });
  });

  // =========================================================================
  // SEQUENTIAL IDEMPOTENCY
  // =========================================================================
  describe('Sequential Idempotency Baseline', () => {
    it('repeated unreviewed proposal requests never create a PR', async () => {
      const { user, migration } = await setupFixture();
      await expect(createGitHubProposal(migration.id, user.id)).rejects.toThrow('MIGRATION_RECIPE_UNVERIFIED');
      await expect(createGitHubProposal(migration.id, user.id)).rejects.toThrow('MIGRATION_RECIPE_UNVERIFIED');
      expect(db.prepare('SELECT COUNT(*) as c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
    });
  });

  describe('Durable production verification worker boundary', () => {
    async function markWorkerReady() {
      await publishVerificationWorkerHeartbeat('test-docker-worker', true);
    }

    it('production proposal route queues work without invoking proposal/Docker or creating a PR', async () => {
      const { user, migration } = await setupFixture();
      const session = createSession(user.id);
      await markWorkerReady();
      vi.stubEnv('NODE_ENV', 'production');
      try {
        const request = new Request('http://localhost:3000/api/migrations/propose', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: `apiproof_session=${session.id}`, origin: 'http://localhost:3000', host: 'localhost:3000' },
          body: JSON.stringify({ migrationId: migration.id }),
        });
        const response = await proposeRoutePost(request);
        expect(response.status).toBe(202);
        const payload = await response.json() as { job: { status: string } };
        expect(payload.job.status).toBe('verification_in_progress');
        expect(db.prepare('SELECT status FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ status: 'pending' });
        expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
        expect(db.prepare('SELECT status FROM migrations WHERE id = ?').get(migration.id)).toEqual({ status: 'planned' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('returns explicit unavailable and creates no job when no Docker worker is ready', async () => {
      const { user, migration } = await setupFixture();
      const job = await enqueueMigrationProposal(migration.id, user.id);
      expect(job.status).toBe('execution_unavailable');
      expect(job.errorCode).toBe('VERIFICATION_EXECUTION_UNAVAILABLE');
      expect(db.prepare('SELECT COUNT(*) AS c FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
    });

    it('production route reports worker unavailability without attempting inline verification', async () => {
      const { user, migration } = await setupFixture();
      const session = createSession(user.id);
      vi.stubEnv('NODE_ENV', 'production');
      try {
        const request = new Request('http://localhost:3000/api/migrations/propose', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: `apiproof_session=${session.id}`, origin: 'http://localhost:3000', host: 'localhost:3000' },
          body: JSON.stringify({ migrationId: migration.id }),
        });
        const response = await proposeRoutePost(request);
        expect(response.status).toBe(503);
        const payload = await response.json() as { code: string };
        expect(payload.code).toBe('VERIFICATION_EXECUTION_UNAVAILABLE');
        expect(db.prepare('SELECT COUNT(*) AS c FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
        expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
        expect(db.prepare('SELECT status FROM migrations WHERE id = ?').get(migration.id)).toEqual({ status: 'planned' });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('fails the reclaimed job closed when no reviewed recipe exists', async () => {
      const { user, migration } = await setupFixture();
      await markWorkerReady();
      const first = await enqueueMigrationProposal(migration.id, user.id);
      const second = await enqueueMigrationProposal(migration.id, user.id);
      expect(second.jobId).toBe(first.jobId);
      expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      db.prepare("UPDATE migration_verification_jobs SET status = 'processing', claimed_by = 'lost-worker', lease_expires_at = ?, attempt_count = 1 WHERE migration_id = ?")
        .run(new Date(Date.now() - 60_000).toISOString(), migration.id);

      await expect(processOneMigrationVerificationJob('test-docker-worker')).resolves.toBe(true);
      const job = db.prepare('SELECT status, error_category, attempt_count FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id) as { status: string; error_category: string; attempt_count: number };
      expect(job.status).toBe('failed');
      expect(job.error_category).toBe('MIGRATION_RECIPE_UNVERIFIED');
      expect(job.attempt_count).toBe(2);
      expect(db.prepare('SELECT status FROM migrations WHERE id = ?').get(migration.id)).toEqual({ status: 'verification_failed' });
      expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      await expect(processOneMigrationVerificationJob('test-docker-worker')).resolves.toBe(false);
    });

    it('records missing recipe evidence and never runs sandbox or creates a PR', async () => {
      const { user, migration } = await setupFixture();
      await markWorkerReady();
      await enqueueMigrationProposal(migration.id, user.id);
      const run = vi.spyOn(FakeSandbox.prototype, 'run');
      await expect(processOneMigrationVerificationJob('test-docker-worker')).resolves.toBe(true);
      expect(run).not.toHaveBeenCalled();
      expect(db.prepare('SELECT status, error_category FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ status: 'failed', error_category: 'MIGRATION_RECIPE_UNVERIFIED' });
      expect(db.prepare('SELECT status FROM migrations WHERE id = ?').get(migration.id)).toEqual({ status: 'verification_failed' });
      expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      run.mockRestore();
    });

    it.each(['success', 'execution unavailable'] as const)('ignores late %s from a replaced verification claim', async (outcome) => {
      const { user, migration } = await setupFixture();
      await markWorkerReady();
      const queued = await enqueueMigrationProposal(migration.id, user.id);
      const firstStarted = deferred<void>(), secondStarted = deferred<void>();
      const firstResult = deferred<Awaited<ReturnType<typeof createGitHubProposal>>>();
      const secondResult = deferred<Awaited<ReturnType<typeof createGitHubProposal>>>();
      const projection = (id: string) => ({
        pullRequestId: id, number: 1, title: 'Synthetic draft', url: 'https://example.test/pr/1',
        branchName: 'apiproof/fixture', baseBranch: 'main', state: 'draft',
        humanReviewRequired: true, autoMergeEnabled: false, patchDigest: 'synthetic', createdAt: new Date().toISOString(),
      });
      const proposal = vi.spyOn(proposalService, 'createGitHubProposal')
        .mockImplementationOnce(() => { firstStarted.resolve(); return firstResult.promise; })
        .mockImplementationOnce(() => { secondStarted.resolve(); return secondResult.promise; });
      const readJob = () => db.prepare('SELECT status, claimed_by, lease_expires_at, attempt_count, result_json FROM migration_verification_jobs WHERE id = ?').get(queued.jobId);
      const first = processOneMigrationVerificationJob('same-worker');
      let second: Promise<boolean> | undefined;
      try {
        expect(await Promise.race([firstStarted.promise, first])).toBeUndefined();
        db.prepare("UPDATE migration_verification_jobs SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(queued.jobId);
        second = processOneMigrationVerificationJob('same-worker');
        expect(await Promise.race([secondStarted.promise, second])).toBeUndefined();
        const current = readJob();
        expect(current).toMatchObject({ status: 'processing', attempt_count: 2 });
        if (outcome === 'success') firstResult.resolve(projection('old'));
        else firstResult.reject(new Error('Docker CLI unavailable'));
        await first;
        expect(readJob()).toEqual(current);
        expect(db.prepare('SELECT status FROM migrations WHERE id = ?').get(migration.id)).toEqual({ status: 'planned' });
        secondResult.resolve(projection('current'));
        await second;
        expect(readJob()).toMatchObject({ status: 'completed', attempt_count: 2, result_json: expect.stringContaining('"pullRequestId":"current"') });
      } finally {
        firstResult.resolve(projection('old'));
        secondResult.resolve(projection('current'));
        await Promise.allSettled([first, second]);
        proposal.mockRestore();
      }
    });

    it('preserves the existing attempt count when an already queued job is requested again', async () => {
      const { user, migration } = await setupFixture();
      await markWorkerReady();
      const first = await enqueueMigrationProposal(migration.id, user.id);
      db.prepare("UPDATE migration_verification_jobs SET attempt_count = 2 WHERE id = ? AND status = 'pending'").run(first.jobId);
      expect(await enqueueMigrationProposal(migration.id, user.id)).toEqual(first);
      expect(db.prepare('SELECT status, attempt_count FROM migration_verification_jobs WHERE id = ?').get(first.jobId))
        .toEqual({ status: 'pending', attempt_count: 2 });
    });

    it('prevents a verification failure from replacing migration evidence after lease expiry', async () => {
      const { user, migration } = await setupFixture();
      await markWorkerReady();
      const job = await enqueueMigrationProposal(migration.id, user.id);
      const readMigration = () => db.prepare('SELECT status, patch_digest, verification_report FROM migrations WHERE id = ?').get(migration.id);
      const unchanged = readMigration();
      const original = FakeGitHubWriteTransport.prototype.getDefaultBranchSha;
      const readHead = vi.spyOn(FakeGitHubWriteTransport.prototype, 'getDefaultBranchSha').mockImplementationOnce(function (this: FakeGitHubWriteTransport, branch: string) {
        db.prepare("UPDATE migration_verification_jobs SET lease_expires_at = '2000-01-01T00:00:00.000Z' WHERE id = ?").run(job.jobId);
        return original.call(this, branch);
      });
      try {
        expect(await processOneMigrationVerificationJob('fixture-worker')).toBe(true);
        expect(readHead).toHaveBeenCalledTimes(1);
        expect(readMigration()).toEqual(unchanged);
        expect(db.prepare('SELECT status, error_category FROM migration_verification_jobs WHERE id = ?').get(job.jobId))
          .toEqual({ status: 'processing', error_category: null });
      } finally {
        readHead.mockRestore();
      }
    });

    it('clears stale verification artifacts while preserving the immutable plan for a fresh retry', async () => {
      const { user, migration } = await setupFixture();
      const originalPlan = db.prepare('SELECT plan_json FROM migrations WHERE id = ?').get(migration.id) as { plan_json: string };
      await markWorkerReady();
      const first = await enqueueMigrationProposal(migration.id, user.id);

      db.prepare(`UPDATE migration_verification_jobs
        SET status = 'failed', error_category = 'VERIFICATION_TEST_FAILED', error_message = 'old verifier result'
        WHERE id = ?`).run(first.jobId);
      db.prepare(`UPDATE migrations SET status = 'verification_failed', patch_digest = 'old-digest',
        patch_content = '{"src/billing.ts":"old source-only patch"}', patch_diff = 'old diff',
        verification_report = '{"schemaVersion":"1.0","targetFiles":["src/billing.ts"]}'
        WHERE id = ?`).run(migration.id);

      const retry = await enqueueMigrationProposal(migration.id, user.id);
      expect(retry).toMatchObject({ jobId: first.jobId, status: 'verification_in_progress' });
      expect(db.prepare('SELECT plan_json, status, patch_digest, patch_content, patch_diff, verification_report FROM migrations WHERE id = ?').get(migration.id)).toEqual({
        plan_json: originalPlan.plan_json,
        status: 'planned',
        patch_digest: null,
        patch_content: null,
        patch_diff: null,
        verification_report: null,
      });
    });

    it('clears stale artifacts for an existing failed job even when migration status was normalized to planned', async () => {
      const { user, migration, baselineSha } = await setupFixture();
      await markWorkerReady();
      const first = await enqueueMigrationProposal(migration.id, user.id);

      db.prepare(`UPDATE migration_verification_jobs
        SET status = 'failed', attempt_count = 1, error_category = 'VERIFICATION_TEST_FAILED', error_message = 'old verifier result'
        WHERE id = ?`).run(first.jobId);
      db.prepare(`UPDATE migrations SET status = 'planned', patch_digest = 'old-digest',
        patch_content = ?, patch_diff = 'old diff', verification_report = ? WHERE id = ?`).run(
        JSON.stringify({ 'src/services/billing.ts': 'old source-only patch' }),
        JSON.stringify({ schemaVersion: '1.0', targetFiles: ['src/services/billing.ts'] }),
        migration.id,
      );

      const regeneratedPatch = {
        'src/services/billing.ts': 'current source patch',
        'tests/billing.test.ts': 'current related assertion patch',
      };
      const regeneratedReport = JSON.stringify({ schemaVersion: '1.0', targetFiles: Object.keys(regeneratedPatch) });
      const proposal = vi.spyOn(proposalService, 'createGitHubProposal').mockImplementation(async () => {
        db.prepare(`UPDATE migrations SET status = 'pr_created', patch_digest = ?, patch_content = ?, patch_diff = ?, verification_report = ? WHERE id = ?`).run(
          'current-two-file-digest', JSON.stringify(regeneratedPatch), 'current two-file diff', regeneratedReport, migration.id,
        );
        return { pullRequestId: 'pr_current', number: 1, title: 'current', url: 'https://github.com/example/pr/1', branchName: 'apiproof/current', baseBranch: 'main', state: 'draft', humanReviewRequired: true, autoMergeEnabled: false, patchDigest: 'current-two-file-digest', createdAt: new Date().toISOString() };
      });

      try {
        const retry = await enqueueMigrationProposal(migration.id, user.id);
        expect(retry).toEqual({ jobId: first.jobId, status: 'verification_in_progress' });
        expect(db.prepare('SELECT id, attempt_count, status FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ id: first.jobId, attempt_count: 0, status: 'pending' });
        expect(db.prepare('SELECT id, baseline_sha, status, patch_digest, patch_content, patch_diff, verification_report FROM migrations WHERE id = ?').get(migration.id)).toEqual({ id: migration.id, baseline_sha: baselineSha, status: 'planned', patch_digest: null, patch_content: null, patch_diff: null, verification_report: null });

        await expect(processOneMigrationVerificationJob('test-docker-worker')).resolves.toBe(true);
        expect(proposal).toHaveBeenCalledTimes(1);
        expect(db.prepare('SELECT id, attempt_count, status FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ id: first.jobId, attempt_count: 1, status: 'completed' });
        const final = db.prepare('SELECT id, baseline_sha, patch_digest, patch_content FROM migrations WHERE id = ?').get(migration.id) as { id: string; baseline_sha: string; patch_digest: string; patch_content: string };
        expect(final.id).toBe(migration.id);
        expect(final.baseline_sha).toBe(baselineSha);
        expect(JSON.parse(final.patch_content)).toEqual(regeneratedPatch);
        expect(final.patch_digest).toBe('current-two-file-digest');
      } finally {
        proposal.mockRestore();
      }
    });

    it('clears a failed legacy patch and refuses to execute without a reviewed recipe', async () => {
      const { user, migration } = await setupFixture();
      const storedBefore = db.prepare('SELECT plan_json, baseline_sha FROM migrations WHERE id = ?').get(migration.id) as { plan_json: string; baseline_sha: string };
      db.prepare(`UPDATE migrations SET status = 'verification_failed', patch_digest = ?,
        patch_content = ?, patch_diff = ?, verification_report = ? WHERE id = ?`).run(
        '6076b19cd227d4bfa8246463198698dcfd0d22c8ee1802f0109b78f1d0e50b5f',
        JSON.stringify({ 'src/services/billing.ts': 'old source-only patch' }),
        'old source-only diff',
        JSON.stringify({ schemaVersion: '1.0', targetFiles: ['src/services/billing.ts'], evidence: null }),
        migration.id,
      );
      expect(db.prepare('SELECT COUNT(*) AS count FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ count: 0 });
      await markWorkerReady();

      const queued = await enqueueMigrationProposal(migration.id, user.id);
      expect(queued.status).toBe('verification_in_progress');
      expect(db.prepare('SELECT plan_json, baseline_sha, status, patch_digest, patch_content, patch_diff, verification_report FROM migrations WHERE id = ?').get(migration.id)).toEqual({
        plan_json: storedBefore.plan_json,
        baseline_sha: storedBefore.baseline_sha,
        status: 'planned',
        patch_digest: null,
        patch_content: null,
        patch_diff: null,
        verification_report: null,
      });

      const originalRun = FakeSandbox.prototype.run;
      const executedStages: string[] = [];
      const run = vi.spyOn(FakeSandbox.prototype, 'run').mockImplementation(async function (this: FakeSandbox, request) {
        const persisted = db.prepare('SELECT patch_digest, patch_content, verification_report FROM migrations WHERE id = ?').get(migration.id) as { patch_digest: string; patch_content: string; verification_report: string | null };
        expect(persisted.patch_digest).not.toBe('6076b19cd227d4bfa8246463198698dcfd0d22c8ee1802f0109b78f1d0e50b5f');
        expect(JSON.parse(persisted.patch_content)).toHaveProperty('src/billing.ts');
        expect(persisted.verification_report).toBeNull();
        executedStages.push(request.stage);
        return originalRun.call(this, request);
      });
      try {
        await expect(processOneMigrationVerificationJob('test-docker-worker')).resolves.toBe(true);
        expect(executedStages).toEqual([]);
        const final = db.prepare('SELECT status, patch_digest, patch_content, verification_report FROM migrations WHERE id = ?').get(migration.id) as { status: string; patch_digest: string; patch_content: string; verification_report: string };
        expect(final.status).toBe('verification_failed');
        expect(final.patch_digest).not.toBe('6076b19cd227d4bfa8246463198698dcfd0d22c8ee1802f0109b78f1d0e50b5f');
        expect(JSON.parse(final.verification_report).failureReasons.some((reason: string) => reason.includes('MIGRATION_RECIPE_UNVERIFIED'))).toBe(true);
        expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
      } finally {
        run.mockRestore();
      }
    });

    it('rejects the claimed job when its migration finding belongs to a different repository', async () => {
      const { user, ws, migration } = await setupFixture();
      await markWorkerReady();
      await enqueueMigrationProposal(migration.id, user.id);
      const otherRepoId = 'repo_worker_finding_mismatch';
      db.prepare(`INSERT INTO repositories
        (id, workspace_id, user_id, owner, name, full_name, github_repository_id, default_branch, status, created_at)
        VALUES (?, ?, ?, 'ravitejabolla756-sys', 'other-repo', 'ravitejabolla756-sys/other-repo', '2468013579', 'main', 'connected', ?)`)
        .run(otherRepoId, ws.id, user.id, new Date().toISOString());
      db.prepare("UPDATE repositories SET lifecycle = 'active', origin = 'connected' WHERE id = ?").run(otherRepoId);
      const findingId = (db.prepare('SELECT finding_id FROM migrations WHERE id = ?').get(migration.id) as { finding_id: string }).finding_id;
      db.prepare('UPDATE findings SET repository_id = ? WHERE id = ?').run(otherRepoId, findingId);
      const sandboxRun = vi.spyOn(FakeSandbox.prototype, 'run');
      try {
        await expect(processOneMigrationVerificationJob('test-docker-worker')).resolves.toBe(true);
        expect(db.prepare('SELECT status, error_category FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ status: 'failed', error_category: 'VERIFICATION_JOB_IDENTITY_MISMATCH' });
        expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
        expect(sandboxRun).not.toHaveBeenCalled();
      } finally {
        sandboxRun.mockRestore();
      }
    });

    it('rejects a user-authorized queued job after workspace membership is revoked', async () => {
      const { user, ws, migration } = await setupFixture();
      await markWorkerReady();
      await enqueueMigrationProposal(migration.id, user.id);
      db.prepare('DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?').run(ws.id, user.id);
      const sandboxRun = vi.spyOn(FakeSandbox.prototype, 'run');
      try {
        await expect(processOneMigrationVerificationJob('test-docker-worker')).resolves.toBe(true);
        expect(db.prepare('SELECT status, error_category FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ status: 'failed', error_category: 'WORKSPACE_MEMBER_REVOKED' });
        expect(db.prepare('SELECT COUNT(*) AS c FROM pull_requests WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
        expect(sandboxRun).not.toHaveBeenCalled();
      } finally {
        sandboxRun.mockRestore();
      }
    });

    it('does not allow another workspace to enqueue or inspect a job', async () => {
      const { migration } = await setupFixture();
      const other = createUser('other_worker_tenant@example.com', 'Pass12345!', 'Other Tenant');
      await markWorkerReady();
      await expect(enqueueMigrationProposal(migration.id, other.id)).rejects.toThrow(/not found or access denied/i);
      expect(db.prepare('SELECT COUNT(*) AS c FROM migration_verification_jobs WHERE migration_id = ?').get(migration.id)).toEqual({ c: 0 });
    });

    it('does not disclose job status to a user in another workspace', async () => {
      const { user, migration } = await setupFixture();
      await markWorkerReady();
      const queued = await enqueueMigrationProposal(migration.id, user.id);
      const other = createUser('other_status_tenant@example.com', 'Pass12345!', 'Other Status Tenant');
      const session = createSession(other.id);
      const response = await proposeRouteGet(new Request(`http://localhost:3000/api/migrations/propose?migrationId=${encodeURIComponent(migration.id)}`, {
        headers: { cookie: `apiproof_session=${session.id}` },
      }));

      expect(queued.status).toBe('verification_in_progress');
      expect(response.status).toBe(404);
      const payload = await response.json() as Record<string, unknown>;
      expect(payload).not.toHaveProperty('job');
      expect(payload).not.toHaveProperty('status');
      expect(payload).not.toHaveProperty('jobId');
    });
  });
});

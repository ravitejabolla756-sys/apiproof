/**
 * Phase 4: Asynchronous Scan Worker Tests
 *
 * Covers:
 *   TEST A: processPendingGitHubScans returns empty result when no jobs exist
 *   TEST B: Job claiming transitions status from pending → processing → terminal
 *   TEST C: batchSize option limits the number of jobs claimed per invocation
 *   TEST D: Job with no active installation is skipped (status='skipped')
 *   TEST E: Job with suspended installation is skipped (status='skipped')
 *   TEST F: Job targeting deleted repository fails cleanly (status='failed')
 *   TEST G: Failed file fetch marks scan record as failed
 *   TEST H: timedOut reverts unprocessed claimed jobs back to pending
 *   TEST I: Successful scan marks scan_request as completed
 *   TEST J: Completed scan persists scan record with correct fields
 *   TEST K: Findings are upserted idempotently across two scans
 *   TEST L: ScanWorkerResult counters correctly reflect per-job outcomes
 *   TEST M: workspace_id mismatch to repository fails with REPOSITORY_NOT_FOUND
 *   TEST N: Multiple independent jobs processed in one invocation
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// ---------------------------------------------------------------------------
// Module-level mocks (MUST be at top level — vi.mock is hoisted by vitest)
// ---------------------------------------------------------------------------

import type * as GitHubModule from '../apps/web/src/lib/server/github.js';
import type * as CoreModule from '@apiproof/core';

// We mock the github module so fetchRemoteRepositoryFiles can be controlled per test.
vi.mock('../apps/web/src/lib/server/github.js', async (importOriginal) => {
  const original = await importOriginal<typeof GitHubModule>();
  return {
    ...original,
    fetchRemoteRepositoryFiles: vi.fn(),
  };
});

// We mock @apiproof/core so no real GitHub App credentials are needed.
vi.mock('@apiproof/core', async (importOriginal) => {
  const original = await importOriginal<typeof CoreModule>();
  return {
    ...original,
    // Use function constructor so `new NodeGitHubAppTokenProvider(...)` works
    NodeGitHubAppTokenProvider: vi.fn(function (this: object) {
      Object.assign(this, {
        getInstallationToken: vi.fn().mockResolvedValue('ghs_mock_token_abcdef'),
      });
    }),
    GitHubAppSourceControlProvider: vi.fn(function (this: object) {
      Object.assign(this, {});
    }),
    loadGitHubAppConfig: vi.fn().mockReturnValue({
      enabled: true,
      appId: '12345',
      appSlug: 'apiproof-test',
      privateKey: '-----BEGIN RSA PRIVATE KEY-----\nMIIplaceholder\n-----END RSA PRIVATE KEY-----',
    }),
  };
});

// ---------------------------------------------------------------------------
// Import after mocks are declared
// ---------------------------------------------------------------------------

import { initDatabase, closeDatabase, getDatabase } from '../apps/web/src/lib/server/db/index.js';
import { createUserWithSession } from '../apps/web/src/lib/server/auth.js';
import { getDefaultWorkspaceForUser } from '../apps/web/src/lib/server/workspace-service.js';
import { processPendingGitHubScans } from '../apps/web/src/lib/server/scan-worker.js';
import { fetchRemoteRepositoryFiles } from '../apps/web/src/lib/server/github.js';
import { POST as workerPostHandler, GET as workerGetHandler, DELETE as workerDeleteHandler } from '../apps/web/src/app/api/internal/scan-worker/route.js';
import { createRepository, createScanRequest, createWorkspaceWithInstallation, makeEmptyFilesResult, randomId } from './helpers/scan-worker-fixtures.js';

// ---------------------------------------------------------------------------
// Test database path
// ---------------------------------------------------------------------------

const TEST_DB_PATH = path.resolve('.tmp/test-phase4-scan-worker.db');

// ---------------------------------------------------------------------------
// Typed mock ref
// ---------------------------------------------------------------------------

const mockFetchRemoteFiles = vi.mocked(fetchRemoteRepositoryFiles);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

// ---------------------------------------------------------------------------
// Test suite
// ---------------------------------------------------------------------------

describe('Phase 4 — Asynchronous Scan Worker', () => {
  beforeEach(() => {
    process.env.APIPROOF_SECRET = 'phase4-test-secret-minimum-32-chars-long';
    process.env.APIPROOF_ENABLE_LIVE_GITHUB = 'true';
    process.env.APIPROOF_DB_PATH = TEST_DB_PATH;
    process.env.GITHUB_APP_ID = '12345';
    process.env.GITHUB_APP_SLUG = 'apiproof-test';
    process.env.GITHUB_APP_PRIVATE_KEY = '-----BEGIN RSA PRIVATE KEY-----\nMIIEplaceholder\n-----END RSA PRIVATE KEY-----';

    if (fs.existsSync(TEST_DB_PATH)) {
      try { fs.unlinkSync(TEST_DB_PATH); } catch { /* ignore */ }
    }
    initDatabase(TEST_DB_PATH);

    // Default mock: succeed with empty repo (no findings)
    mockFetchRemoteFiles.mockResolvedValue(makeEmptyFilesResult());
  });

  afterEach(() => {
    delete process.env.PROVIDER_INTELLIGENCE_V1_ENABLED;
    delete process.env.APIPROOF_ENABLE_LIVE_GITHUB;
    try { closeDatabase(); } catch { /* ignore */ }
    if (fs.existsSync(TEST_DB_PATH)) {
      try { fs.unlinkSync(TEST_DB_PATH); } catch { /* ignore */ }
    }
    vi.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // TEST A: Empty queue
  // -------------------------------------------------------------------------
  it('TEST A: returns empty result when no pending jobs exist', async () => {
    const result = await processPendingGitHubScans({ batchSize: 5 });

    expect(result.jobsClaimed).toBe(0);
    expect(result.jobsCompleted).toBe(0);
    expect(result.jobsFailed).toBe(0);
    expect(result.jobsSkipped).toBe(0);
    expect(result.results).toHaveLength(0);
    expect(result.timedOut).toBe(false);
  });

  // -------------------------------------------------------------------------
  // TEST B: Job claiming transitions status
  // -------------------------------------------------------------------------
  it('TEST B: claimed job transitions from pending to terminal state after execution', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-b@example.com', 'inst_test_b');
    const repoId = await createRepository(workspaceId, userId);
    await createScanRequest(workspaceId, repoId);

    const db = getDatabase();
    const before = await db.queryOne<{ status: string }>(
      'SELECT status FROM github_scan_requests WHERE repository_id = ?', [repoId]
    );
    expect(before?.status).toBe('pending');

    mockFetchRemoteFiles.mockRejectedValueOnce(new Error('FETCH_FAIL_B'));
    await processPendingGitHubScans({ batchSize: 1 });

    const after = await db.queryOne<{ status: string }>(
      'SELECT status FROM github_scan_requests WHERE repository_id = ?', [repoId]
    );
    expect(after?.status).not.toBe('pending');
    expect(after?.status).not.toBe('processing');
  });

  // -------------------------------------------------------------------------
  // TEST C: batchSize limits jobs per invocation
  // -------------------------------------------------------------------------
  it('TEST C: batchSize limits the number of jobs claimed per invocation', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-c@example.com', 'inst_test_c');
    const repoId = await createRepository(workspaceId, userId);

    for (let i = 0; i < 4; i++) {
      await createScanRequest(workspaceId, repoId, `sha_c_${String(i).padStart(39, '0')}`);
    }

    mockFetchRemoteFiles.mockRejectedValue(new Error('FAIL_LIMIT_TEST'));

    const result = await processPendingGitHubScans({ batchSize: 2 });
    expect(result.jobsClaimed).toBe(2);
    expect(result.results).toHaveLength(2);

    const db = getDatabase();
    const remaining = await db.query<{ status: string }>(
      "SELECT status FROM github_scan_requests WHERE repository_id = ? AND status = 'pending'", [repoId]
    );
    expect(remaining.length).toBe(2);
  });

  // -------------------------------------------------------------------------
  // TEST D: No active installation → skipped
  // -------------------------------------------------------------------------
  it('TEST D: job with no active installation is skipped', async () => {
    const { user } = await createUserWithSession('test-d@example.com', 'Pass1234!', 'Test D');
    const ws = await getDefaultWorkspaceForUser(user.id);
    const repoId = await createRepository(ws.id, user.id);
    const reqId = await createScanRequest(ws.id, repoId);

    const result = await processPendingGitHubScans({ batchSize: 1 });

    expect(result.jobsClaimed).toBe(1);
    expect(result.jobsSkipped).toBe(1);
    expect(result.jobsCompleted).toBe(0);

    const jobResult = result.results.find((r) => r.scanRequestId === reqId);
    expect(jobResult?.status).toBe('skipped');
    expect(jobResult?.error).toContain('NO_ACTIVE_INSTALLATION');

    const db = getDatabase();
    const req = await db.queryOne<{ status: string }>(
      'SELECT status FROM github_scan_requests WHERE id = ?', [reqId]
    );
    expect(req?.status).toBe('failed');
  });

  // -------------------------------------------------------------------------
  // TEST E: Suspended installation → skipped
  // -------------------------------------------------------------------------
  it('TEST E: job with suspended installation is skipped', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation(
      'test-e@example.com', 'inst_test_e', 'suspended'
    );
    const repoId = await createRepository(workspaceId, userId);
    const reqId = await createScanRequest(workspaceId, repoId);

    const result = await processPendingGitHubScans({ batchSize: 1 });

    expect(result.jobsSkipped).toBe(1);
    const jobResult = result.results.find((r) => r.scanRequestId === reqId);
    expect(jobResult?.status).toBe('skipped');
    expect(jobResult?.error).toContain('INSTALLATION_SUSPENDED');
  });

  // -------------------------------------------------------------------------
  // TEST F: Repository not found → failed
  // -------------------------------------------------------------------------
  it('TEST F: job where repository belongs to different workspace fails with REPOSITORY_NOT_FOUND', async () => {
    // Create workspace A with an installation and a repository
    const { workspaceId: wsA, userId: userA } = await createWorkspaceWithInstallation(
      'test-f-a@example.com', 'inst_test_f_a'
    );
    // Create workspace B with its own installation (so the job has an active installation)
    const { workspaceId: wsB } = await createWorkspaceWithInstallation(
      'test-f-b@example.com', 'inst_test_f_b'
    );

    const repoA = await createRepository(wsA, userA, '-f');

    // Scan request claims workspace B but points at repoA (different workspace → REPOSITORY_NOT_FOUND)
    const db = getDatabase();
    const reqId = randomId('gsrq');
    await db.execute(`
      INSERT INTO github_scan_requests (id, workspace_id, repository_id, commit_sha, ref, status, created_at)
      VALUES (?, ?, ?, 'sha_f_mismatch_0000000000000000000', 'refs/heads/main', 'pending', ?)
    `, [reqId, wsB, repoA, new Date().toISOString()]);

    const result = await processPendingGitHubScans({ batchSize: 1 });

    expect(result.jobsFailed).toBe(1);
    const jobResult = result.results.find((r) => r.scanRequestId === reqId);
    expect(jobResult?.status).toBe('failed');
    expect(jobResult?.error).toContain('REPOSITORY_NOT_FOUND');
  });

  // -------------------------------------------------------------------------
  // TEST G: Failed file fetch → scan record marked failed
  // -------------------------------------------------------------------------
  it('TEST G: failed file fetch marks scan record as failed in the database', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-g@example.com', 'inst_test_g');
    const repoId = await createRepository(workspaceId, userId);
    const reqId = await createScanRequest(workspaceId, repoId);

    mockFetchRemoteFiles.mockRejectedValueOnce(new Error('GITHUB_FILE_FETCH_ERROR'));

    const result = await processPendingGitHubScans({ batchSize: 1 });

    expect(result.jobsFailed).toBe(1);
    const jobResult = result.results.find((r) => r.scanRequestId === reqId);
    expect(jobResult?.status).toBe('failed');
    expect(jobResult?.error).toContain('GITHUB_FILE_FETCH_ERROR');

    const db = getDatabase();
    const scan = await db.queryOne<{ status: string; error_message: string }>(
      'SELECT status, error_message FROM scans WHERE repository_id = ? ORDER BY started_at DESC LIMIT 1',
      [repoId]
    );
    expect(scan?.status).toBe('failed');
    expect(scan?.error_message).toContain('GITHUB_FILE_FETCH_ERROR');
  });

  // -------------------------------------------------------------------------
  // TEST H: Timeout reverts unprocessed jobs back to pending
  // -------------------------------------------------------------------------
  it('TEST H: timeout reverts unprocessed claimed jobs back to pending', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-h@example.com', 'inst_test_h');
    const repoId = await createRepository(workspaceId, userId);

    for (let i = 0; i < 3; i++) {
      await createScanRequest(workspaceId, repoId, `sha_h_${String(i).padStart(39, '0')}`);
    }

    // timeoutMs=0: fires immediately, reverting all claimed jobs before any are executed
    const result = await processPendingGitHubScans({ batchSize: 3, timeoutMs: 0 });

    expect(result.timedOut).toBe(true);

    const db = getDatabase();
    const processingRows = await db.query<{ id: string }>(
      "SELECT id FROM github_scan_requests WHERE repository_id = ? AND status = 'processing'", [repoId]
    );
    expect(processingRows.length).toBe(0);
  });

  // -------------------------------------------------------------------------
  // TEST I: Successful scan marks scan_request as completed
  // -------------------------------------------------------------------------
  it('TEST I: successful scan marks scan_request as completed', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-i@example.com', 'inst_test_i');
    const repoId = await createRepository(workspaceId, userId);
    const sha = 'abc123def456abc123def456abc123def456abc1';
    const reqId = await createScanRequest(workspaceId, repoId, sha);

    mockFetchRemoteFiles.mockResolvedValueOnce(makeEmptyFilesResult(sha));

    const result = await processPendingGitHubScans({ batchSize: 1 });

    const db = getDatabase();
    const req = await db.queryOne<{ status: string }>(
      'SELECT status FROM github_scan_requests WHERE id = ?', [reqId]
    );
    expect(req?.status).toBe('completed');

    expect(result.jobsCompleted).toBe(1);
    const jobResult = result.results.find((r) => r.scanRequestId === reqId);
    expect(jobResult?.status).toBe('completed');
    expect(jobResult?.scanId).toBeDefined();
    expect(jobResult?.findingsCount).toBe(0);
  });

  // -------------------------------------------------------------------------
  // TEST J: Completed scan persists scan record correctly
  // -------------------------------------------------------------------------
  it('TEST J: completed scan persists scan record with status=completed and completed_at', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-j@example.com', 'inst_test_j');
    const repoId = await createRepository(workspaceId, userId);
    const sha = 'def456abc123def456abc123def456abc123def4';
    await createScanRequest(workspaceId, repoId, sha);

    mockFetchRemoteFiles.mockResolvedValueOnce(makeEmptyFilesResult(sha));

    const result = await processPendingGitHubScans({ batchSize: 1 });
    const scanId = result.results[0]?.scanId;
    expect(scanId).toBeDefined();

    const db = getDatabase();
    const scan = await db.queryOne<{ status: string; sha: string; completed_at: string | null; raw_result: string | null }>(
      'SELECT status, sha, completed_at, raw_result FROM scans WHERE id = ?', [scanId]
    );
    expect(scan?.status).toBe('completed');
    expect(scan?.sha).toBe(sha);
    expect(scan?.completed_at).toBeTruthy();
    expect(JSON.parse(scan?.raw_result ?? 'null')).toMatchObject({
      schemaVersion: 1,
      usageIR: expect.any(Array),
      usageIRTruncated: false,
      providers: expect.arrayContaining([
        expect.objectContaining({ provider: 'stripe', detected: false, usageCount: 0, mappedSymbolCount: 0 }),
      ]),
    });
  });

  it('persists one discovery-only provider without creating a breaking-change finding', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('discovery@example.com', 'inst_discovery');
    const repoId = await createRepository(workspaceId, userId);
    const sha = crypto.randomBytes(20).toString('hex');
    await createScanRequest(workspaceId, repoId, sha);
    mockFetchRemoteFiles.mockResolvedValueOnce({
      headSha: sha, defaultBranch: 'main', files: new Map([
        ['package.json', JSON.stringify({ dependencies: { openai: '4.0.0' } })],
        ['src/client.ts', "import OpenAI from 'openai';"],
      ]),
    });

    const result = await processPendingGitHubScans({ batchSize: 1 });
    expect(result.results[0]?.status).toBe('completed');
    expect(result.results[0]?.findingsCount).toBe(0);
    const scan = await getDatabase().queryOne<{ raw_result: string; findings_count: number }>(
      'SELECT raw_result, findings_count FROM scans WHERE id = ?', [result.results[0]?.scanId]
    );
    expect(scan?.findings_count).toBe(0);
    const raw = JSON.parse(scan?.raw_result ?? 'null') as { usageIR: unknown[]; discovery: { providers: Array<{ providerId: string; evidence: unknown[] }> } };
    expect(Array.isArray(raw.usageIR)).toBe(true);
    expect(raw.discovery.providers).toHaveLength(1);
    expect(raw.discovery.providers[0]?.providerId).toBe('openai');
    expect(raw.discovery.providers[0]?.evidence).toHaveLength(2);
  });

  // -------------------------------------------------------------------------
  // TEST K: Findings are upserted idempotently
  // -------------------------------------------------------------------------
  it('TEST K: findings are upserted idempotently when same symbols scanned twice', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-k@example.com', 'inst_test_k');
    const repoId = await createRepository(workspaceId, userId);

    const stripeFiles = new Map<string, string>([
      ['package.json', JSON.stringify({ name: 'test-k', dependencies: { stripe: '^16.0.0' } })],
      ['src/billing.ts', `import Stripe from 'stripe';
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!);
export async function createSub(customerId: string, priceId: string, couponId: string) {
  return stripe.subscriptions.create({ customer: customerId, items: [{ price: priceId }], coupon: couponId });
}`],
    ]);

    // First scan
    const sha1 = 'aaa000000000000000000000000000000000000a';
    await createScanRequest(workspaceId, repoId, sha1);
    mockFetchRemoteFiles.mockResolvedValueOnce({ files: stripeFiles, headSha: sha1, defaultBranch: 'main' });
    await processPendingGitHubScans({ batchSize: 1 });

    const db = getDatabase();
    const countAfterFirst = (await db.query('SELECT id FROM findings WHERE repository_id = ?', [repoId])).length;

    // Second scan (different SHA)
    const sha2 = 'bbb000000000000000000000000000000000000b';
    await createScanRequest(workspaceId, repoId, sha2);
    mockFetchRemoteFiles.mockResolvedValueOnce({ files: stripeFiles, headSha: sha2, defaultBranch: 'main' });
    await processPendingGitHubScans({ batchSize: 1 });

    const countAfterSecond = (await db.query('SELECT id FROM findings WHERE repository_id = ?', [repoId])).length;

    // No duplicate rows — same symbol should be upserted
    expect(countAfterSecond).toBe(countAfterFirst);
  });

  // -------------------------------------------------------------------------
  // TEST L: Result counters reflect per-job outcomes
  // -------------------------------------------------------------------------
  it('TEST L: result counters correctly reflect completed/failed/skipped across multiple jobs', async () => {
    // Workspace A: has installation (fetch will fail → failed)
    const { workspaceId: wsA, userId: userA } = await createWorkspaceWithInstallation(
      'test-l-a@example.com', 'inst_test_l_a'
    );
    const repoA = await createRepository(wsA, userA, '-l-a');
    await createScanRequest(wsA, repoA, 'sha_l_a_' + '0'.repeat(33));

    // Workspace B: no installation (→ skipped)
    const { user: userB } = await createUserWithSession('test-l-b@example.com', 'Pass1234!', 'B');
    const wsB = await getDefaultWorkspaceForUser(userB.id);
    const repoB = await createRepository(wsB.id, userB.id, '-l-b');
    await createScanRequest(wsB.id, repoB, 'sha_l_b_' + '0'.repeat(33));

    mockFetchRemoteFiles.mockRejectedValue(new Error('FAIL_L'));

    const result = await processPendingGitHubScans({ batchSize: 5 });

    expect(result.jobsClaimed).toBe(2);
    expect(result.jobsFailed + result.jobsSkipped).toBe(2);
    expect(result.results).toHaveLength(2);
  });

  // -------------------------------------------------------------------------
  // TEST M: workspace_id mismatch → REPOSITORY_NOT_FOUND
  // -------------------------------------------------------------------------
  it('TEST M: scan_request with workspace_id mismatch to repository fails safely', async () => {
    const { workspaceId: wsA, userId: userA } = await createWorkspaceWithInstallation(
      'test-m-a@example.com', 'inst_test_m_a'
    );
    const { workspaceId: wsB } = await createWorkspaceWithInstallation(
      'test-m-b@example.com', 'inst_test_m_b'
    );

    const repoA = await createRepository(wsA, userA, '-m');

    // Scan request claims wsB but points at repoA (which belongs to wsA)
    const db = getDatabase();
    const reqId = randomId('gsrq');
    await db.execute(`
      INSERT INTO github_scan_requests (id, workspace_id, repository_id, commit_sha, ref, status, created_at)
      VALUES (?, ?, ?, 'sha_m_mismatch_000000000000000000000', 'refs/heads/main', 'pending', ?)
    `, [reqId, wsB, repoA, new Date().toISOString()]);

    const result = await processPendingGitHubScans({ batchSize: 1 });

    const jobResult = result.results.find((r) => r.scanRequestId === reqId);
    expect(jobResult?.status).toBe('failed');
    expect(jobResult?.error).toContain('REPOSITORY_NOT_FOUND');
  });

  // -------------------------------------------------------------------------
  // TEST N: Multiple independent jobs processed in one invocation
  // -------------------------------------------------------------------------
  it('TEST N: multiple independent jobs all processed in a single invocation', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-n@example.com', 'inst_test_n');

    const db = getDatabase();
    for (let i = 0; i < 3; i++) {
      const repoId = randomId('repo');
      const now = new Date().toISOString();
      await db.execute(`
        INSERT INTO repositories (id, workspace_id, user_id, owner, name, full_name, github_repository_id, default_branch, status, created_at)
        VALUES (?, ?, ?, 'test-org', ?, ?, '99${i}000', 'main', 'connected', ?)
      `, [repoId, workspaceId, userId, `repo-n-${i}`, `test-org/repo-n-${i}`, now]);
      await createScanRequest(workspaceId, repoId, `sha_n_${i}_${'0'.repeat(38)}`);
    }

    // All will fail on file fetch
    mockFetchRemoteFiles.mockRejectedValue(new Error('BULK_FAIL_N'));

    const result = await processPendingGitHubScans({ batchSize: 10 });

    expect(result.jobsClaimed).toBe(3);
    expect(result.results).toHaveLength(3);
    expect(result.jobsFailed).toBe(3);
  });

  // -------------------------------------------------------------------------
  // TEST O: Stale job recovery
  // -------------------------------------------------------------------------
  it('TEST O: stale processing job older than 5 minutes is recovered and executed', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-o@example.com', 'inst_test_o');
    const repoId = await createRepository(workspaceId, userId);
    const staleReqId = randomId('gsrq');

    const db = getDatabase();
    // Insert a job created 10 minutes ago in 'processing' state (stale)
    const tenMinAgo = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    await db.execute(`
      INSERT INTO github_scan_requests (id, workspace_id, repository_id, commit_sha, ref, status, created_at)
      VALUES (?, ?, ?, 'sha_o_stale_000000000000000000000000', 'refs/heads/main', 'processing', ?)
    `, [staleReqId, workspaceId, repoId, tenMinAgo]);

    mockFetchRemoteFiles.mockResolvedValueOnce(makeEmptyFilesResult('sha_o_stale_000000000000000000000000'));

    const result = await processPendingGitHubScans({ batchSize: 1 });

    expect(result.jobsClaimed).toBe(1);
    expect(result.jobsCompleted).toBe(1);
    const jobRes = result.results.find((r) => r.scanRequestId === staleReqId);
    expect(jobRes?.status).toBe('completed');
  });

  it.each(['success', 'failure'] as const)('discards an expired worker %s after another worker reclaims its scan', async (outcome) => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('lease-race@example.test', 'lease_race');
    const repoId = await createRepository(workspaceId, userId);
    const sha = 'a'.repeat(40);
    const requestId = await createScanRequest(workspaceId, repoId, sha);
    const db = getDatabase();
    const initialFetch = deferred<void>();
    const reclaimedFetch = deferred<void>();
    const initialSource = deferred<ReturnType<typeof makeEmptyFilesResult>>();
    const reclaimedSource = deferred<ReturnType<typeof makeEmptyFilesResult>>();
    mockFetchRemoteFiles.mockImplementationOnce(() => {
      initialFetch.resolve();
      return initialSource.promise;
    }).mockImplementationOnce(() => {
      reclaimedFetch.resolve();
      return reclaimedSource.promise;
    });

    const original = processPendingGitHubScans({ batchSize: 1 });
    let reclaimed: ReturnType<typeof processPendingGitHubScans> | undefined;
    try {
      expect(await Promise.race([initialFetch.promise, original])).toBeUndefined();
      await db.execute('UPDATE github_scan_requests SET lease_expires_at = ? WHERE id = ?', [
        '2000-01-01T00:00:00.000Z', requestId,
      ]);
      reclaimed = processPendingGitHubScans({ batchSize: 1 });
      expect(await Promise.race([reclaimedFetch.promise, reclaimed])).toBeUndefined();
      const active = await db.queryOne('SELECT status, attempt_count, claimed_at, lease_expires_at FROM github_scan_requests WHERE id = ?', [requestId]);
      expect(active).toMatchObject({ status: 'processing', attempt_count: 2 });
      if (outcome === 'success') initialSource.resolve(makeEmptyFilesResult(sha));
      else initialSource.reject(new Error('Synthetic source failure'));

      const stale = await original;
      expect(stale).toMatchObject({
        jobsCompleted: 0,
        jobsFailed: 0,
        jobsSkipped: 1,
        results: [{ scanRequestId: requestId, status: 'skipped', error: 'SCAN_LEASE_LOST' }],
      });
      expect(await db.queryOne('SELECT status, attempt_count, claimed_at, lease_expires_at FROM github_scan_requests WHERE id = ?', [requestId]))
        .toEqual(active);
      expect(await db.query('SELECT status, error_message, raw_result FROM scans WHERE repository_id = ?', [repoId]))
        .toEqual([{ status: 'running', error_message: null, raw_result: null }]);

      reclaimedSource.resolve(makeEmptyFilesResult(sha));
      expect(await reclaimed).toMatchObject({ jobsCompleted: 1, jobsFailed: 0 });
      expect(await db.query('SELECT status FROM scans WHERE repository_id = ?', [repoId])).toEqual([{ status: 'completed' }]);
      expect(await db.queryOne('SELECT status, attempt_count FROM github_scan_requests WHERE id = ?', [requestId]))
        .toEqual({ status: 'completed', attempt_count: 2 });
    } finally {
      initialSource.resolve(makeEmptyFilesResult(sha));
      reclaimedSource.resolve(makeEmptyFilesResult(sha));
      await Promise.allSettled([original, reclaimed]);
    }
  });

  // -------------------------------------------------------------------------
  // TEST P: Route authentication and fail-closed security
  // -------------------------------------------------------------------------
  it('TEST P: worker supports authenticated GET/POST, rejects invalid credentials, and returns 405 for unsupported methods', async () => {
    const origSecret = process.env.CRON_SECRET;

    try {
      type WorkerReq = Parameters<typeof workerPostHandler>[0];

      // 1. Unset CRON_SECRET → always 401
      delete process.env.CRON_SECRET;
      const reqNoSecret = new Request('http://localhost/api/internal/scan-worker', { method: 'POST' });
      const resNoSecret = await workerPostHandler(reqNoSecret as unknown as WorkerReq);
      expect(resNoSecret.status).toBe(401);

      // GET is a supported Vercel Cron method, but remains protected.
      const resUnauthenticatedGet = await workerGetHandler(
        new Request('http://localhost/api/internal/scan-worker', { method: 'GET' }) as unknown as Parameters<typeof workerGetHandler>[0],
      );
      expect(resUnauthenticatedGet.status).toBe(401);

      // 2. Set CRON_SECRET
      process.env.CRON_SECRET = 'super-secret-cron-token-12345';

      // 3. No Authorization header → 401
      const reqNoAuth = new Request('http://localhost/api/internal/scan-worker', { method: 'POST' });
      const resNoAuth = await workerPostHandler(reqNoAuth as unknown as WorkerReq);
      expect(resNoAuth.status).toBe(401);

      // 4. Invalid Authorization header → 401
      const reqWrongAuth = new Request('http://localhost/api/internal/scan-worker', {
        method: 'POST',
        headers: { authorization: 'Bearer wrong-secret' },
      });
      const resWrongAuth = await workerPostHandler(reqWrongAuth as unknown as WorkerReq);
      expect(resWrongAuth.status).toBe(401);

      // Unsupported methods are rejected before any worker operation.
      const resAuthenticatedDelete = await workerDeleteHandler(
        new Request('http://localhost/api/internal/scan-worker', {
          method: 'DELETE',
          headers: { authorization: 'Bearer super-secret-cron-token-12345' },
        }) as unknown as Parameters<typeof workerDeleteHandler>[0],
      );
      expect(resAuthenticatedDelete.status).toBe(405);
      expect(resAuthenticatedDelete.headers.get('allow')).toBe('GET, POST');

      // 5. Valid Authorization header → 200
      const reqValidAuth = new Request('http://localhost/api/internal/scan-worker', {
        method: 'POST',
        headers: { authorization: 'Bearer super-secret-cron-token-12345' },
      });
      const resValidAuth = await workerPostHandler(reqValidAuth as unknown as WorkerReq);
      expect(resValidAuth.status).toBe(200);
      const postBody = await resValidAuth.json() as { ok: boolean; jobsClaimed: number; jobsCompleted: number };
      expect(postBody.ok).toBe(true);
      expect(postBody.jobsClaimed).toBe(0);
      expect(postBody.jobsCompleted).toBe(0);

      // GET is also authorized for Vercel Cron and invokes the worker.
      const reqValidGet = new Request('http://localhost/api/internal/scan-worker', {
        method: 'GET',
        headers: { authorization: 'Bearer super-secret-cron-token-12345' },
      });
      const resValidGet = await workerGetHandler(reqValidGet as unknown as Parameters<typeof workerGetHandler>[0]);
      expect(resValidGet.status).toBe(200);
      expect((await resValidGet.json() as { ok: boolean }).ok).toBe(true);
    } finally {
      if (origSecret) {
        process.env.CRON_SECRET = origSecret;
      } else {
        delete process.env.CRON_SECRET;
      }
    }
  });

  // -------------------------------------------------------------------------
  // TEST Q: Claim isolation logic ignores existing processing jobs
  // -------------------------------------------------------------------------
  it('TEST Q: worker claims only pending jobs when active processing jobs exist', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('test-q@example.com', 'inst_test_q');
    const repoId = await createRepository(workspaceId, userId);
    const db = getDatabase();
    const now = new Date().toISOString();

    // Active job 1: processing (created just now, so NOT stale)
    const activeReqId = randomId('gsrq');
    await db.execute(`
      INSERT INTO github_scan_requests (id, workspace_id, repository_id, commit_sha, ref, status, created_at)
      VALUES (?, ?, ?, 'sha_q_active_000000000000000000000000', 'refs/heads/main', 'processing', ?)
    `, [activeReqId, workspaceId, repoId, now]);

    // Pending job 2: pending
    const pendingReqId = await createScanRequest(workspaceId, repoId, 'sha_q_pending_00000000000000000000000');

    mockFetchRemoteFiles.mockResolvedValueOnce(makeEmptyFilesResult('sha_q_pending_00000000000000000000000'));

    const result = await processPendingGitHubScans({ batchSize: 1 });

    expect(result.jobsClaimed).toBe(1);
    expect(result.results[0]?.scanRequestId).toBe(pendingReqId);
  });

  it('claims one request exactly once when two worker invocations race', async () => {
    const { workspaceId, userId } = await createWorkspaceWithInstallation('race-worker@example.com', 'inst_race_worker');
    const repoId = await createRepository(workspaceId, userId);
    await createScanRequest(workspaceId, repoId, 'race_sha_000000000000000000000000000000000000');

    const [first, second] = await Promise.all([
      processPendingGitHubScans({ batchSize: 1 }),
      processPendingGitHubScans({ batchSize: 1 }),
    ]);

    expect(first.jobsClaimed + second.jobsClaimed).toBe(1);
    const rows = await getDatabase().query<{ status: string }>(
      'SELECT status FROM github_scan_requests WHERE repository_id = ?', [repoId]
    );
    expect(rows).toHaveLength(1);
    expect(['completed', 'failed', 'pending']).toContain(rows[0]?.status);
  });
});

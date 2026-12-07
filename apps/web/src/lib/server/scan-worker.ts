/**
 * Phase 4: Asynchronous Scan Worker
 *
 * Processes pending scan requests from github_scan_requests atomically.
 * Uses FOR UPDATE SKIP LOCKED on PostgreSQL and a serialized UPDATE-then-SELECT
 * pattern on SQLite.
 *
 * Design constraints:
 * - Bounded execution: configurable batchSize and timeoutMs per invocation.
 * - No permanently running process assumed — runs per Vercel cron / internal route call.
 * - Idempotent: UNIQUE(repository_id, commit_sha) prevents double-work at DB level.
 * - Workspace installation token is ephemeral and never persisted.
 * - Fails fast if APIPROOF_SECRET is absent (delegated to getVerifierSecret).
 */

import crypto from 'node:crypto';
import { getDatabase } from './db/index.js';
import { enqueueNewFindingNotifications } from './slack-notifications.js';
import { getWorkspaceGitHubInstallation } from './workspace-service.js';
import { fetchRemoteRepositoryFiles, createWorkspaceGitHubSourceControlProvider } from './github.js';
import { TypeScriptRepositoryAnalyzer, RepositorySnapshot, discoverProviders, runProductizationScan } from '@apiproof/analyzers';
import { takeRepositoryCompatibilityPolicy } from '@apiproof/shared';
import { StripeProvider, TwilioProvider, DISCOVERY_PROVIDER_REGISTRY } from '@apiproof/providers';
import type { ApiProvider } from '@apiproof/core';
import type { NormalizedUsageIR, ScanResult } from '@apiproof/shared';
import type { RepositoryPolicyEvaluation } from '@apiproof/shared';
import { loadActiveProductionRegistry, loadProviderRegistry } from './registry-utils.js';
import { completeScanWorkerJob, ensureScanWorkerSchema, lockScanWorkerJob, markScanWorkerJobFailed, revertScanWorkerJobToPending, SCAN_WORKER_MAX_ATTEMPTS, withSqliteClaimLock, type ScanWorkerJobState } from './scan-worker-state.js';
import { logger } from './logger.js';
import { summarizeScanCompatibility } from './scan-compatibility-evidence.js';
import { scanResultWithDiscovery } from './scan-discovery-evidence.js';
import { providerIntelligenceV1Enabled, workerRuntimeIdentity } from './provider-intelligence-feature.js';
import { productizationFindings, type ProductizationFinding } from './productization-worker.js';
import { transitionFindingInTransaction } from './finding-lifecycle.js';
import { boundedProductizationProjection, safeFailureCode } from './productization-persistence.js';
import { replaceRepositoryProviderUsage } from './repository-provider-usage.js';
import { extractSourceSnippet } from './scan-snippet.js';
import { assertFounderScanProtectionConfigured } from './founder-scan-authorization.js';
import { buildWorkerScope } from './scan-worker-scope.js';
import { getTelemetrySink, type TelemetrySink } from './observability.js';
export { getScanWorkerMetrics } from './scan-worker-metrics.js';
export type { ScanWorkerMetrics } from './scan-worker-metrics.js';
// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ScanWorkerOptions {
  batchSize?: number | undefined;
  timeoutMs?: number | undefined;
  repositoryId?: string | undefined;
  telemetry?: TelemetrySink | undefined;
}

export interface ScanWorkerJobResult {
  scanRequestId: string;
  repositoryId: string;
  commitSha: string;
  status: 'completed' | 'failed' | 'skipped';
  scanId?: string;
  findingsCount?: number;
  analysisComplete?: boolean;
  policyEvaluation?: RepositoryPolicyEvaluation | null;
  error?: string;
}

export interface ScanWorkerResult {
  jobsClaimed: number;
  jobsCompleted: number;
  jobsFailed: number;
  jobsSkipped: number;
  results: ScanWorkerJobResult[];
  timedOut: boolean;
}

// ---------------------------------------------------------------------------
// Internal types
// ---------------------------------------------------------------------------

interface PendingScanRequest extends ScanWorkerJobState {
  workspace_id: string;
  ref: string;
  created_at: string;
}

type UnclaimedScanRequest = Omit<PendingScanRequest, 'claimed_at'>;

interface RepositoryRow {
  id: string;
  workspace_id: string;
  owner: string;
  name: string;
  full_name: string;
  github_repository_id: string;
  default_branch: string;
}

// ---------------------------------------------------------------------------
// Job claiming
// ---------------------------------------------------------------------------

/**
 * Claims up to `limit` pending scan requests atomically.
 * Also recovers expired leases. Legacy rows without a lease are recovered
 * only when their original creation timestamp is older than the safety window.
 *
 * PostgreSQL: uses SELECT ... FOR UPDATE SKIP LOCKED to avoid contention.
 * SQLite: uses transaction-isolated SELECT pending -> UPDATE claimed IDs.
 */
async function claimPendingJobs(limit: number, options: ScanWorkerOptions): Promise<PendingScanRequest[]> {
  const db = getDatabase();
  await ensureScanWorkerSchema(db);
  const now = new Date();
  const nowIso = now.toISOString();
  const legacyStaleThreshold = new Date(now.getTime() - 5 * 60 * 1000).toISOString();
  const leaseExpiry = new Date(now.getTime() + 10 * 60 * 1000).toISOString();
  const claimed = (rows: UnclaimedScanRequest[]): PendingScanRequest[] => rows.map((row) => ({
    ...row,
    claimed_at: nowIso,
    attempt_count: row.attempt_count + 1,
  }));

  if (db.engine === 'postgres') {
    // PostgreSQL atomic claim using FOR UPDATE SKIP LOCKED
    return await db.transaction(async (tx) => {
      // Recover only expired leases. created_at is not a valid worker lease.
      const recoveryScope = buildWorkerScope('postgres', options, 3);
      await tx.execute(`
        UPDATE github_scan_requests
        SET status = CASE WHEN attempt_count >= ${SCAN_WORKER_MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
            last_error_category = CASE WHEN attempt_count >= ${SCAN_WORKER_MAX_ATTEMPTS} THEN 'WORKER_LEASE_EXPIRED' ELSE last_error_category END,
            claimed_at = NULL, lease_expires_at = NULL
        WHERE status = 'processing' AND (
          (lease_expires_at IS NOT NULL AND lease_expires_at < $1) OR
          (lease_expires_at IS NULL AND created_at < $2)
        )${recoveryScope.sql}
      `, [nowIso, legacyStaleThreshold, ...recoveryScope.params]);

      const selectScope = buildWorkerScope('postgres', options, 2);
      const rows = await tx.query<UnclaimedScanRequest>(`
        SELECT id, workspace_id, repository_id, commit_sha, ref, created_at, attempt_count
        FROM github_scan_requests
        WHERE status = 'pending'${selectScope.sql}
        ORDER BY created_at ASC
        LIMIT $1
        FOR UPDATE SKIP LOCKED
      `, [limit, ...selectScope.params]);

      if (rows.length === 0) {
        return [];
      }

      const ids = rows.map((r) => r.id);
      const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
      await tx.execute(
        `UPDATE github_scan_requests
         SET status = 'processing', claimed_at = $${ids.length + 1}, lease_expires_at = $${ids.length + 2},
             attempt_count = attempt_count + 1
         WHERE id IN (${placeholders})`,
        [...ids, nowIso, leaseExpiry]
      );

      return claimed(rows);
    });
  }

  // SQLite: serialized write transaction — select pending IDs first, then update those exact IDs
  return await withSqliteClaimLock(() => db.transaction(async (tx) => {
    const scope = buildWorkerScope('sqlite', options, 1);
    // Recover only expired leases. created_at is not a valid worker lease.
    await tx.execute(`
      UPDATE github_scan_requests
      SET status = CASE WHEN attempt_count >= ${SCAN_WORKER_MAX_ATTEMPTS} THEN 'failed' ELSE 'pending' END,
          last_error_category = CASE WHEN attempt_count >= ${SCAN_WORKER_MAX_ATTEMPTS} THEN 'WORKER_LEASE_EXPIRED' ELSE last_error_category END,
          claimed_at = NULL, lease_expires_at = NULL
      WHERE status = 'processing' AND (
          (lease_expires_at IS NOT NULL AND lease_expires_at < ?) OR
          (lease_expires_at IS NULL AND created_at < ?)
        )${scope.sql}
    `, [nowIso, legacyStaleThreshold, ...scope.params]);

    const rows = await tx.query<UnclaimedScanRequest>(`
      SELECT id, workspace_id, repository_id, commit_sha, ref, created_at, attempt_count
      FROM github_scan_requests
      WHERE status = 'pending'${scope.sql}
      ORDER BY created_at ASC
      LIMIT ?
    `, [...scope.params, limit]);

    if (rows.length === 0) {
      return [];
    }

    const ids = rows.map((r) => r.id);
    const placeholders = ids.map(() => '?').join(', ');
    await tx.execute(
      `UPDATE github_scan_requests
       SET status = 'processing', claimed_at = ?, lease_expires_at = ?, attempt_count = attempt_count + 1
       WHERE id IN (${placeholders})`,
      [nowIso, leaseExpiry, ...ids]
    );

    return claimed(rows);
  }));
}

// ---------------------------------------------------------------------------
// Per-job execution
// ---------------------------------------------------------------------------

/**
 * Executes a single scan job for a claimed github_scan_requests row.
 *
 * Fetches files at the exact commit SHA from the workspace's GitHub App installation,
 * runs the existing APIProof AST engine, persists findings idempotently, and
 * marks the scan request as completed or failed.
 */
async function executeJob(job: PendingScanRequest): Promise<ScanWorkerJobResult> {
  const db = getDatabase();
  const now = new Date().toISOString();
  const startedAtMs = Date.now();
  const identity = { scanRequestId: job.id, repositoryId: job.repository_id, commitSha: job.commit_sha };
  const lostClaim = (): ScanWorkerJobResult => ({ ...identity, status: 'skipped', error: 'SCAN_LEASE_LOST' });

  // 1. Resolve repository record
  const repo = await db.queryOne<RepositoryRow>(`
    SELECT id, workspace_id, owner, name, full_name, github_repository_id, default_branch, lifecycle
    FROM repositories
    WHERE id = ? AND workspace_id = ? AND lifecycle = 'active'
  `, [job.repository_id, job.workspace_id]);

  if (!repo) {
    if (!await markScanWorkerJobFailed(db, job, 'REPOSITORY_NOT_FOUND', 'repository deleted or workspace mismatch.')) return lostClaim();
    return {
      scanRequestId: job.id,
      repositoryId: job.repository_id,
      commitSha: job.commit_sha,
      status: 'failed',
      error: 'REPOSITORY_NOT_FOUND',
    };
  }

  const expectedRef = `refs/heads/${repo.default_branch}`;
  if (job.ref !== expectedRef) {
    if (!await markScanWorkerJobFailed(db, job, 'REF_MISMATCH', `scan ref does not match repository default branch ${repo.default_branch}.`)) return lostClaim();
    return {
      scanRequestId: job.id,
      repositoryId: repo.id,
      commitSha: job.commit_sha,
      status: 'failed',
      error: 'REF_MISMATCH',
    };
  }

  // 2. Resolve workspace installation (include inactive to detect suspended/deleted)
  const installation = await getWorkspaceGitHubInstallation(job.workspace_id, { includeInactive: true });
  if (!installation) {
    if (!await markScanWorkerJobFailed(db, job, 'NO_ACTIVE_INSTALLATION', 'workspace has no active GitHub App installation.')) return lostClaim();
    return {
      scanRequestId: job.id,
      repositoryId: job.repository_id,
      commitSha: job.commit_sha,
      status: 'skipped',
      error: 'NO_ACTIVE_INSTALLATION',
    };
  }

  if (installation.status !== 'active') {
    const category = `INSTALLATION_${installation.status.toUpperCase()}`;
    const reason = `${category}: installation is not active.`;
    if (!await markScanWorkerJobFailed(db, job, category, reason)) return lostClaim();
    return {
      scanRequestId: job.id,
      repositoryId: job.repository_id,
      commitSha: job.commit_sha,
      status: 'skipped',
      error: reason,
    };
  }

  // 3. Reuse the durable scan row created by the webhook when possible.
  // This prevents retries/reconciliation from producing duplicate scan records.
  const scan = await db.transaction(async (tx) => {
    if (!await lockScanWorkerJob(tx, job)) return { status: 'lost' } as const;
    const existingScan = await tx.queryOne<{ id: string; status: string }>(`
      SELECT id, status FROM scans
      WHERE repository_id = ? AND sha = ?
      ORDER BY started_at ASC LIMIT 1
    `, [repo.id, job.commit_sha]);
    const scanId = existingScan?.id ?? `scn_${crypto.randomBytes(12).toString('hex')}`;
    if (existingScan?.status === 'completed') {
      return await completeScanWorkerJob(tx, job)
        ? { status: 'completed', scanId } as const
        : { status: 'lost' } as const;
    }
    if (providerIntelligenceV1Enabled() && !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(job.commit_sha)) {
      return { status: 'invalid' } as const;
    }
    await tx.execute(existingScan
      ? `UPDATE scans SET status = 'running', error_message = NULL, started_at = ? WHERE id = ?`
      : `INSERT INTO scans (id, repository_id, sha, status, provider, started_at)
         VALUES (?, ?, ?, 'running', 'multi-provider', ?)`,
      existingScan ? [now, scanId] : [scanId, repo.id, job.commit_sha, now]);
    return { status: 'running', scanId } as const;
  });
  if (scan.status === 'lost') return lostClaim();
  if (scan.status === 'invalid') {
    return await markScanWorkerJobFailed(db, job, 'INVALID_BASELINE_SHA', 'INVALID_BASELINE_SHA')
      ? { ...identity, status: 'failed', error: 'INVALID_BASELINE_SHA' }
      : lostClaim();
  }
  const { scanId } = scan;
  if (scan.status === 'completed') return { ...identity, status: 'completed', scanId };

  try {
    // 5. Fetch files at exact commit SHA
    const provider = createWorkspaceGitHubSourceControlProvider({
      installationId: installation.installationId,
      repositoryId: repo.github_repository_id,
      owner: repo.owner,
      repository: repo.name,
    });

    let filesMap = new Map<string, string>();
    let headSha = job.commit_sha;
    let snapshotComplete = false;
    let repositoryPolicy: ReturnType<typeof takeRepositoryCompatibilityPolicy> = undefined;

    try {
      const remoteData = await fetchRemoteRepositoryFiles(provider, job.commit_sha);
      filesMap = remoteData.files;
      repositoryPolicy = takeRepositoryCompatibilityPolicy(filesMap);
      headSha = remoteData.headSha;
      snapshotComplete = remoteData.snapshotComplete === true;
      if (headSha !== job.commit_sha) {
        throw new Error('BASELINE_SHA_MISMATCH: GitHub returned a different source revision.');
      }
    } catch (fetchErr) {
      // Fail the job — do not fall back to fixture for async webhook-triggered scans
      const errorCode = safeFailureCode(fetchErr, 'SOURCE_FETCH_FAILED');
      const category = errorCode.startsWith('GITHUB_') ? 'GITHUB_NETWORK' : 'SOURCE_FETCH_FAILED';
      if (!await markScanWorkerJobFailed(db, job, category, errorCode, { scanId, repositoryFullName: repo.full_name, durationMs: Date.now() - startedAtMs })) return lostClaim();
      return {
        scanRequestId: job.id,
        repositoryId: repo.id,
        commitSha: job.commit_sha,
        status: 'failed',
        error: errorCode,
      };
    }

    // 6. Build snapshot and detect providers
    const snapshot = RepositorySnapshot.fromMemory(repo.name, filesMap);
    const productizationEnabled = providerIntelligenceV1Enabled();
    const activeProductionRegistry = productizationEnabled ? await loadActiveProductionRegistry(repo.workspace_id) : undefined;
    const productization = productizationEnabled
      ? await runProductizationScan({ repositoryId: repo.id, workspaceId: repo.workspace_id, baselineSha: headSha, scanId, files: filesMap, snapshotComplete, ...(repositoryPolicy ? { policy: repositoryPolicy } : {}), ...(activeProductionRegistry ? { registry: activeProductionRegistry } : {}) })
      : null;
    const analyzer = new TypeScriptRepositoryAnalyzer();
    const providersToAnalyze: Array<{ id: 'stripe' | 'twilio'; provider: ApiProvider }> = [];
    const pkgContent = filesMap.get('package.json');
    // Preserve legacy reviewed adapters as a bridge for provider rules that
    // have not yet been projected into the normalized registry (notably Stripe).
    // This avoids losing established coverage during productization rollout.
    if (pkgContent) {
      try {
        const pkg = JSON.parse(pkgContent) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
        const deps = { ...pkg.dependencies, ...pkg.devDependencies };
        if (deps.stripe) providersToAnalyze.push({ id: 'stripe', provider: new StripeProvider() });
        if (deps.twilio) providersToAnalyze.push({ id: 'twilio', provider: new TwilioProvider() });
      } catch {
        // unparseable package.json — still run with no providers (yields empty findings)
      }
    }
    if (!productizationEnabled && providersToAnalyze.length === 0) {
      providersToAnalyze.push({ id: 'stripe', provider: new StripeProvider() });
    }

    // 7. Run AST analysis
    const collectedFindings: ProductizationFinding[] = [];

    let totalFilesAnalyzed = 0, inputDigest = snapshot.digest();
    const compatibilityResults: ScanResult[] = [];

    if (productization) {
      totalFilesAnalyzed = productization.metrics.analyzedFiles;
      inputDigest = productization.baselineSha;
      collectedFindings.push(...productizationFindings(productization, filesMap));
    }

    for (const { id: provId, provider } of providersToAnalyze) {
      const scanResult = await analyzer.analyze(snapshot, provider.descriptor);
      compatibilityResults.push(scanResult);
      totalFilesAnalyzed = Math.max(totalFilesAnalyzed, scanResult.coverage.filesAnalyzed);
      if (!productization) inputDigest = scanResult.audit.inputDigest;

      const registryChanges = await loadProviderRegistry(provId, repo.workspace_id);
      for (const change of registryChanges) {
        const { impacts } = provider.matchImpact(scanResult, change);
        for (const impact of impacts) {
          const findingId = `fnd_${crypto.randomBytes(12).toString('hex')}`;
          const filePath = impact.location.file;
          const lineNumber = impact.location.start.line;
          const fileRaw = filesMap.get(filePath) ?? '';
          const snippet = extractSourceSnippet(fileRaw, lineNumber);

          collectedFindings.push({
            id: findingId,
            changeId: change.id,
            provider: provId,
            title: change.title,
            description: change.description,
            severity: change.severity,
            confidence: impact.confidence,
            filePath,
            lineNumber,
            symbol: impact.symbol,
            reason: impact.reason,
            reasonCodes: impact.reasonCodes,
            evidence: impact.evidence,
            sourceSnippet: snippet,
            sourceDigest: crypto.createHash('sha256').update(fileRaw).digest('hex'),
          });
        }
      }
    }

    // 8. Persist findings idempotently + finalize scan
    const completedAt = new Date().toISOString(), newlyCreatedFindingIds: string[] = [];
    const discoveredProviders = productization?.discoveries ?? discoverProviders(filesMap, DISCOVERY_PROVIDER_REGISTRY);
    const persistedScanResult = productization ? { schemaVersion: 2, productization: boundedProductizationProjection(productization) } : scanResultWithDiscovery(summarizeScanCompatibility(compatibilityResults), discoveredProviders, compatibilityResults.flatMap((result) => (result as unknown as { usageIR?: NormalizedUsageIR[] }).usageIR ?? []));
    const committed = await db.transaction(async (tx) => {
      // The terminal transition locks the claim until commit and rolls back
      // together with every dependent result or notification write.
      if (!await completeScanWorkerJob(tx, job)) return false;
      const activeFindingIds: string[] = [];

      for (const f of collectedFindings) {
        const existing = await tx.queryOne<{ id: string; status: string }>(`
          SELECT id, status FROM findings
          WHERE repository_id = ? AND change_id = ? AND file_path = ? AND symbol = ?
        `, [repo.id, f.changeId, f.filePath, f.symbol]);

        if (existing) {
          await tx.execute(`
            UPDATE findings
            SET scan_id = ?,
                line_number = ?,
                confidence = ?,
                reason = ?,
                reason_codes = ?,
                evidence = ?,
                source_snippet = ?,
                source_digest = ?
            WHERE id = ?
          `, [scanId, f.lineNumber, f.confidence, f.reason, JSON.stringify(f.reasonCodes), JSON.stringify(f.evidence), f.sourceSnippet, f.sourceDigest, existing.id]);
          activeFindingIds.push(existing.id);
        } else {
          await tx.execute(`
            INSERT INTO findings (
              id, scan_id, repository_id, usage_id, change_id, provider, title, description,
              severity, confidence, file_path, line_number, symbol, status, reason, reason_codes,
              evidence, source_snippet, source_digest, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?)
          `, [
            f.id, scanId, repo.id, f.id, f.changeId, f.provider, f.title, f.description,
            f.severity, f.confidence, f.filePath, f.lineNumber, f.symbol, f.reason,
            JSON.stringify(f.reasonCodes), JSON.stringify(f.evidence), f.sourceSnippet, f.sourceDigest, now,
          ]);
          activeFindingIds.push(f.id); newlyCreatedFindingIds.push(f.id);
        }
      }

      const absentFindingPlaceholders = activeFindingIds.map(() => '?').join(', ');
      const absentFindings = await tx.query<{ id: string }>(`
        SELECT id
        FROM findings
        WHERE repository_id = ?
          AND status IN ('open', 'affected')
          ${activeFindingIds.length > 0 ? `AND id NOT IN (${absentFindingPlaceholders})` : ''}
      `, [repo.id, ...activeFindingIds]);

      await tx.execute(`
        UPDATE scans
        SET status = 'completed',
            sha = ?,
            input_digest = ?,
            files_analyzed = ?,
            findings_count = ?,
            raw_result = ?,
            completed_at = ?
        WHERE id = ?
      `, [headSha, inputDigest, totalFilesAnalyzed, activeFindingIds.length,
        JSON.stringify(persistedScanResult), completedAt, scanId]);

      for (const finding of absentFindings) {
        await transitionFindingInTransaction(tx, {
          findingId: finding.id,
          workspaceId: repo.workspace_id,
          toState: 'verified_resolved',
          reason: 'finding_absent_from_completed_scan',
          idempotencyKey: `finding:${finding.id}:scan:${scanId}:verified-resolved`,
          evidence: { scanId, baselineSha: headSha },
        });
      }

      await tx.execute(`
        UPDATE repositories SET status = ?, last_scan_at = ? WHERE id = ?
      `, [collectedFindings.length > 0 ? 'affected' : 'healthy', completedAt, repo.id]);
      await replaceRepositoryProviderUsage(tx, { repositoryId: repo.id, workspaceId: repo.workspace_id, scanId, observedAt: completedAt, providerIds: productization ? [...productization.discoveries.map((item) => item.providerId), ...productization.usageIR.map((item) => item.providerId)] : [...discoveredProviders.map((item) => item.providerId), ...compatibilityResults.map((result) => result.provider)] });

      await enqueueNewFindingNotifications(newlyCreatedFindingIds, tx);
      return true;
    });
    if (!committed) return lostClaim();

    logger.info('scan_worker_job_completed', {
      scanRequestId: job.id,
      repositoryId: repo.id,
      repositoryFullName: repo.full_name,
      commitSha: headSha,
      attempt: job.attempt_count,
      finalStatus: 'completed',
      findingsCount: collectedFindings.length,
      durationMs: Date.now() - startedAtMs,
    });

    return {
      scanRequestId: job.id,
      repositoryId: repo.id,
      commitSha: headSha,
      status: 'completed',
      scanId,
      findingsCount: collectedFindings.length,
      ...(productization ? { analysisComplete: productization.analysisComplete, policyEvaluation: productization.policyEvaluation ?? null } : {}),
    };
  } catch (error) {
    const errorCode = safeFailureCode(error, 'SCAN_EXECUTION_FAILED');
    const failed = await markScanWorkerJobFailed(db, job, 'SCAN_EXECUTION_FAILED', errorCode, {
      scanId,
      repositoryFullName: repo.full_name,
      errorCode,
      durationMs: Date.now() - startedAtMs,
    });
    if (!failed) return lostClaim();
    return {
      scanRequestId: job.id,
      repositoryId: repo.id,
      commitSha: job.commit_sha,
      status: 'failed',
      error: errorCode,
    };
  }
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Processes pending async scan jobs from the github_scan_requests queue.
 *
 * Designed for Vercel serverless invocation via an internal protected route.
 * Bounded by batchSize and timeoutMs to stay within function time limits.
 */
export async function processPendingGitHubScans(options: ScanWorkerOptions = {}): Promise<ScanWorkerResult> {
  logger.info('scan_worker_runtime', workerRuntimeIdentity());
  // The authenticated worker may drain a bounded batch across workspaces. Each
  // claimed row is still checked against its repository's workspace and active
  // GitHub installation before any source fetch occurs.
  assertFounderScanProtectionConfigured();
  const telemetry = getTelemetrySink(options.telemetry);
  const batchSize = Math.min(options.batchSize ?? 5, 20); // hard cap at 20
  const timeoutMs = Math.min(options.timeoutMs ?? 50_000, 270_000); // hard cap at 270s (Vercel Pro max)
  const deadline = Date.now() + timeoutMs;
  const results: ScanWorkerJobResult[] = [];
  let timedOut = false;

  // Claim jobs atomically
  const jobs = await claimPendingJobs(batchSize, options);

  if (jobs.length === 0) {
    return {
      jobsClaimed: 0,
      jobsCompleted: 0,
      jobsFailed: 0,
      jobsSkipped: 0,
      results: [],
      timedOut: false,
    };
  }

  for (const job of jobs) {
    if (Date.now() >= deadline) {
      timedOut = true;
      // Release only the unstarted claims still owned by this invocation.
      for (const remaining of jobs.slice(jobs.indexOf(job))) {
        await revertScanWorkerJobToPending(getDatabase(), remaining);
      }
      break;
    }

    const result = await executeJob(job);
    const queueLagMs = Date.now() - Date.parse(job.created_at);
    if (Number.isFinite(queueLagMs) && queueLagMs >= 0) {
      telemetry.observe('scan_queue_lag', queueLagMs, { job_type: 'repository_scan', lag_ms: queueLagMs });
    }
    if (result.status === 'failed') {
      telemetry.increment('worker_failures', 1, { job_type: 'repository_scan', reason: result.error ?? 'SCAN_FAILED' });
    }
    results.push(result);
  }

  return {
    jobsClaimed: jobs.length,
    jobsCompleted: results.filter((r) => r.status === 'completed').length,
    jobsFailed: results.filter((r) => r.status === 'failed').length,
    jobsSkipped: results.filter((r) => r.status === 'skipped').length,
    results,
    timedOut,
  };
}

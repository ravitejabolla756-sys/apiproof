import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  applyCandidate,
  buildPatchContext,
  computeCanonicalPatchDigest,
  cleanupPatchWorkspace,
  createSourcePatchWorkspace,
  createVerificationEvidence,
  findWorkspaceContentDrift,
  createMigrationPatchAdapter,
  DockerSandbox,
  FakeSandbox,
  verifyPatchedFixture,
  assertVerificationWorkspaceBounds,
  buildVerificationWorkspaceCommands,
  provisionVerificationDependencies,
  cleanupProvisionedDependencies,
  isVerificationWorkspacePath,
  loadGitHubAppConfig,
  NodeGitHubAppTokenProvider,
  GitHubAppSourceControlProvider,
  FetchGitHubReadTransport,
  type ExecutionSandbox,
  type VerifiedMigrationArtifact,
} from '@apiproof/core';
import { MigrationPlanSchema, VerificationReportSchema, VerificationSnapshotEvidenceSchema } from '@apiproof/shared';
import { buildMigrationRecipe, evaluateRedGreenVerification } from '@apiproof/shared';
import type { PlanningInput, VerificationReport, VerificationSnapshotEvidence, CompatibilityResult } from '@apiproof/shared';
import { DISCOVERY_PROVIDERS } from '@apiproof/providers';
import { RepositorySnapshot, TypeScriptRepositoryAnalyzer, usageFindingToCompatibilityUsage, evaluateRegisteredCompatibility } from '@apiproof/analyzers';
import { getDatabase } from './db/index.js';
import { isApprovedDynamicProductionChange, loadActiveProductionRegistry, loadApprovedDynamicPatchRule, loadProviderRegistry } from './registry-utils.js';
import { getWorkspaceGitHubInstallation } from './workspace-service.js';
import { createSyntheticTestFixtureFiles } from './test-fixture-source.js';
import { digestMigrationProofBundle, readBoundMigrationProof } from './migration-proof.js';
import { getVerifiedMigrationRecipeForChange } from './migration-recipe-library.js';

export interface MigrationVerificationOptions {
  sandbox?: ExecutionSandbox;
  sourceFiles?: Readonly<Record<string, string>>;
  sourceSha?: string;
}

export interface MigrationVerificationResult {
  patchDigest: string;
  patchContent: Record<string, string>;
  patchDiff: string;
  evidence: VerifiedMigrationArtifact;
  report: VerificationReport;
  wrapper: Record<string, unknown>;
}

export type MigrationVerificationRepo = { id: string; workspace_id: string; owner: string; name: string; full_name: string; github_repository_id: string; default_branch: string; lifecycle?: string };
export type MigrationVerificationFinding = { id: string; repository_id: string; usage_id: string; change_id: string; provider: string; confidence: number; file_path: string; line_number: number; symbol: string; reason: string; reason_codes: string; evidence: string; source_snippet: string | null; source_digest?: string | null };
export type MigrationVerificationMigration = { id: string; finding_id: string; repository_id: string; plan_id: string; plan_json: string; patch_diff: string | null; patch_digest: string | null; patch_content?: string | null; baseline_sha?: string | null; verification_report: string | null };

function digest(value: string): string { return crypto.createHash('sha256').update(value).digest('hex'); }

export function validateExactMigrationSource(input: { expectedBaselineSha: string; actualBaselineSha: string; expectedPath: string; actualPath: string; source: string | undefined; expectedSourceDigest: string | undefined }): void {
  if (input.expectedBaselineSha !== input.actualBaselineSha) throw new Error('BASELINE_SHA_MISMATCH: Source was fetched from a different commit.');
  if (input.expectedPath !== input.actualPath) throw new Error('TARGET_PATH_MISMATCH: Fetched source path is not the approved target path.');
  if (input.source === undefined) throw new Error('SOURCE_FILE_NOT_FOUND: Approved target source could not be fetched.');
  if (!input.expectedSourceDigest || digest(input.source) !== input.expectedSourceDigest) throw new Error('SOURCE_DIGEST_MISMATCH: Fetched source does not match scan evidence.');
}

export async function verifyMigrationForProposal(input: { migration: MigrationVerificationMigration; finding: MigrationVerificationFinding; repo: MigrationVerificationRepo; options?: MigrationVerificationOptions }): Promise<MigrationVerificationResult> {
  let baselineSha: string | undefined;
  let workspace: Awaited<ReturnType<typeof createSourcePatchWorkspace>> | undefined;
  let provisioning: Awaited<ReturnType<typeof provisionVerificationDependencies>> | undefined;
  let attemptedPatch: { patchDigest: string; patchContent: Record<string, string>; patchDiff: string; targetFiles: string[]; sourceDigests: Record<string, string>; resultingDigests: Record<string, string> } | undefined;
  let failurePersisted = false;
  try {
    if (process.env.NODE_ENV !== 'test' && input.options && Object.keys(input.options).length) throw new Error('VERIFICATION_TEST_OVERRIDE_FORBIDDEN: Captured source and sandbox overrides are test-only.');
    if (input.repo.lifecycle && input.repo.lifecycle !== 'active') throw new Error('REPOSITORY_NOT_ACTIVE: Historical or disconnected repositories cannot produce migration verification evidence.');
    baselineSha = input.migration.baseline_sha?.trim();
    if (!baselineSha || !/^[a-f0-9]{40}$/i.test(baselineSha)) throw new Error('BASELINE_SHA_INVALID: Migration is not bound to a valid scan commit.');
    const scan = await getDatabase().queryOne<{ id: string; sha: string; repository_id: string; status: string }>('SELECT id, sha, repository_id, status FROM scans WHERE id = (SELECT scan_id FROM findings WHERE id = ?)', [input.finding.id]);
    if (!scan || scan.status !== 'completed' || scan.repository_id !== input.repo.id || scan.sha !== baselineSha) throw new Error('BASELINE_SHA_MISMATCH: Migration baseline does not match the completed scan baseline.');

    const plan = MigrationPlanSchema.parse(JSON.parse(input.migration.plan_json));
    const changeList = await loadProviderRegistry(input.finding.provider, input.repo.workspace_id);
    const change = changeList.find((candidate) => candidate.id === input.finding.change_id);
    if (!change) throw new Error('CHANGE_NOT_FOUND: Migration change is not present in the approved registry.');
    const dynamicChange = await isApprovedDynamicProductionChange(input.finding.provider, input.finding.change_id, input.repo.workspace_id);
    const dynamicPatchRule = await loadApprovedDynamicPatchRule(input.finding.provider, input.finding.change_id, input.repo.workspace_id);
    if (dynamicChange && !dynamicPatchRule) throw new Error('DYNAMIC_REMEDIATION_UNAVAILABLE: Approved dynamic finding has no source-bound executable migration template; review-only remediation is required.');
    const verifiedRecipe = getVerifiedMigrationRecipeForChange(process.cwd(), input.finding.provider, input.finding.change_id)
      ?? (dynamicChange && dynamicPatchRule ? buildMigrationRecipe({
        providerId: input.finding.provider,
        changeId: input.finding.change_id,
        changeDigest: dynamicPatchRule.changeDigest,
        transformation: dynamicPatchRule.transformation,
        supportedLanguages: ['typescript', 'javascript'],
        sources: [...new Set([...(change.sourceUrl ? [change.sourceUrl] : []), ...(change.evidenceSources ?? []).map((source) => source.url)])],
        limitations: ['Bound to the workspace-approved, source-validated deterministic rule; static analysis limits still apply.'],
      }) : undefined);
    if (!verifiedRecipe) throw new Error('MIGRATION_RECIPE_UNVERIFIED: No digest-bound reviewed deterministic recipe exists for this change.');

    const sourceSnapshot = input.options?.sourceFiles
      ? { files: new Map(Object.entries(input.options.sourceFiles)), discoveredFiles: Object.keys(input.options.sourceFiles), skippedFiles: [], inaccessibleFiles: [], retrievalTruncated: false }
      : await fetchExactSource(input.repo, baselineSha);
    const files = sourceSnapshot.files;
    assertVerificationWorkspaceBounds(files);
    const source = files.get(input.finding.file_path);
    if (source === undefined) throw new Error(`SOURCE_FILE_NOT_FOUND: ${input.finding.file_path} was not present at baseline ${baselineSha}.`);
    const sourceDigest = digest(source);
    if (input.finding.source_digest && sourceDigest !== input.finding.source_digest) throw new Error('SOURCE_DIGEST_MISMATCH: Baseline source differs from scan evidence.');
    if (!input.finding.source_digest && process.env.NODE_ENV === 'production') throw new Error('SOURCE_DIGEST_MISSING: Scan evidence lacks the exact target source digest.');
    if (input.options?.sourceSha && input.options.sourceSha !== baselineSha) throw new Error('BASELINE_SHA_MISMATCH: Source provider returned a different commit.');

    const planningInput = buildPlanningInput(input.finding, input.repo.full_name, change as unknown as PlanningInput['change']);
    workspace = await createSourcePatchWorkspace(input.repo.github_repository_id, Object.fromEntries(files));
    const inferredColumn = inferSymbolColumn(source, input.finding.line_number, input.finding.symbol);
    const normalizedInput = inferredColumn ? { ...planningInput, impacts: planningInput.impacts.map((impact) => ({ ...impact, location: { ...impact.location, start: { ...impact.location.start, column: inferredColumn } } })) } : planningInput;
    const workspacePlan = { ...plan, repository: workspace.directory, affectedLocations: inferredColumn ? plan.affectedLocations.map((location) => ({ ...location, column: inferredColumn })) : plan.affectedLocations };
    const workspaceInput = { ...normalizedInput, repository: workspace.directory } as PlanningInput;
    if (workspacePlan.affectedLocations.length !== 1 || workspacePlan.affectedLocations[0]?.file !== input.finding.file_path) throw new Error('TARGET_PATH_MISMATCH: Approved migration target does not match the finding path.');
    const context = await buildPatchContext(workspace, workspaceInput, workspacePlan, dynamicPatchRule ? { rule: dynamicPatchRule } : undefined);
    if (context.changeDigest !== verifiedRecipe.changeDigest) throw new Error('MIGRATION_RECIPE_STALE: Recipe digest does not match the canonical deterministic patch change.');
    const recipeId = verifiedRecipe.recipeId;
    const generated = await createMigrationPatchAdapter({ mode: 'deterministic' }).generate(context);
    const patch = await applyCandidate(workspace, context, generated);
    if (patch.status !== 'PATCH_READY_FOR_VALIDATION' || !patch.files.length || patch.validation.some((item) => !item.passed)) throw new Error(`PATCH_REJECTED: Deterministic patch was not safely applied (${patch.status}).`);
    const patchContent: Record<string, string> = {};
    for (const file of patch.files) {
      const result = await fs.readFile(path.join(workspace.directory, file.path), 'utf8');
      if (digest(result) !== file.patchedDigest) throw new Error(`RESULT_DIGEST_MISMATCH: ${file.path}`);
      patchContent[file.path] = result;
    }
    const patchDigest = computeCanonicalPatchDigest(patchContent);
    if (input.migration.patch_digest && input.migration.patch_digest !== patchDigest) throw new Error('PATCH_DIGEST_MISMATCH: Existing persisted patch belongs to a different deterministic result. Retry must explicitly invalidate the failed attempt first.');
    const patchDiff = patch.files.map((file) => file.unifiedDiff).join('\n');
    const targetFiles = patch.files.map((file) => file.path).sort();
    const sourceDigests = Object.fromEntries(patch.files.map((file) => [file.path, file.originalDigest]));
    const resultingDigests = Object.fromEntries(patch.files.map((file) => [file.path, file.patchedDigest ?? digest(patchContent[file.path]!) ]));
    attemptedPatch = { patchDigest, patchContent, patchDiff, targetFiles, sourceDigests, resultingDigests };

    const afterFiles = new Map(files);
    for (const [file, content] of Object.entries(patchContent)) afterFiles.set(file, content);
    const productionRegistry = await loadActiveProductionRegistry(input.repo.workspace_id);
    const recipeEvidence = await analyzeMigrationSnapshot({
      files, afterFiles, sourceSha: baselineSha, recipeId, changeId: input.finding.change_id,
      recipeLimitations: verifiedRecipe.limitations,
      providerId: input.finding.provider, registry: productionRegistry,
      discoveredFiles: sourceSnapshot.discoveredFiles, skippedFiles: sourceSnapshot.skippedFiles,
      inaccessibleFiles: sourceSnapshot.inaccessibleFiles, retrievalTruncated: sourceSnapshot.retrievalTruncated,
    });
    const snapshotEvidence = recipeEvidence.snapshotEvidence;
    if (snapshotEvidence.completeness !== 'COMPLETE' || recipeEvidence.beforeProof.status !== 'AFFECTED' || recipeEvidence.afterProof.status !== 'NOT_AFFECTED' || recipeEvidence.newlyAffectedChanges.length) {
      const incomplete = snapshotEvidence.completeness !== 'COMPLETE';
      const report = VerificationReportSchema.parse({
        verificationId: `verification-${incomplete ? 'incomplete' : 'failed'}-${input.migration.id}`,
        patchId: `patch-${input.migration.id}`,
        fixtureId: `migration-${input.migration.id.replace(/[^a-z0-9-]/gi, '-')}`,
        status: incomplete ? 'VERIFICATION_INCOMPLETE' : 'VERIFICATION_FAILED',
        workspace: workspace.directory,
        steps: [],
        summary: { buildPassed: false, typecheckPassed: false, testPassed: false, statement: incomplete ? 'Compatibility analysis is incomplete for the recipe-scoped source snapshot.' : 'Red/green compatibility requirements were not satisfied.' },
        environment: { runtime: 'not-started', node: process.version, lifecycleScriptsEnabled: false, inheritedEnvironment: [] },
        networkPolicy: { mode: 'NETWORK_DISABLED', enforced: true },
        resourceLimits: { timeoutMs: 90000, memoryMb: 768, cpu: 'bounded', maxOutputBytes: 65536 },
        artifacts: [],
        warnings: [incomplete ? 'ANALYSIS_INCOMPLETE' : 'RED_GREEN_COMPATIBILITY_FAILED', ...snapshotEvidence.limitations, ...recipeEvidence.newlyAffectedChanges.map((id) => `NEW_INCOMPATIBILITY:${id}`)],
        requiresHumanReview: true,
      });
      const wrapper = { schemaVersion: '1.0', migrationId: input.migration.id, repositoryId: input.repo.github_repository_id, baselineSha, snapshotEvidence, beforeProof: recipeEvidence.beforeProof, afterProof: recipeEvidence.afterProof, report, evidence: null, failureReasons: [incomplete ? 'ANALYSIS_INCOMPLETE' : 'RED_GREEN_COMPATIBILITY_FAILED'] };
      await getDatabase().execute('UPDATE migrations SET patch_digest = ?, patch_content = ?, patch_diff = ?, verification_report = ?, status = ? WHERE id = ?', [patchDigest, JSON.stringify(patchContent), patchDiff, JSON.stringify(wrapper), incomplete ? 'verification_unavailable' : 'verification_failed', input.migration.id]);
      failurePersisted = true;
      throw new Error(incomplete ? 'VERIFICATION_INCOMPLETE: Recipe-scoped compatibility snapshot is not proven complete.' : 'VERIFICATION_FAILED: Red/green compatibility verification failed.');
    }

    // Persist the freshly generated patch before execution. A failed run has
    // patch provenance but no verification evidence and cannot authorize PR creation.
    await getDatabase().execute(`UPDATE migrations SET patch_digest = ?, patch_content = ?, patch_diff = ?, verification_report = NULL
      WHERE id = ? AND status <> 'pr_created'`, [patchDigest, JSON.stringify(patchContent), patchDiff, input.migration.id]);

    const sandbox = input.options?.sandbox ?? (process.env.NODE_ENV === 'test' ? new FakeSandbox() : new DockerSandbox());
    if (process.env.NODE_ENV === 'production' && !(sandbox instanceof DockerSandbox)) {
      throw new Error('VERIFICATION_EXECUTION_SANDBOX_REQUIRED: Production proposals require the isolated Docker sandbox.');
    }
    const fixture = buildVerificationWorkspaceCommands(
      `migration-${input.migration.id.replace(/[^a-z0-9-]/gi, '-')}`,
      files,
    );
    if (sandbox instanceof DockerSandbox) provisioning = await provisionVerificationDependencies(files, fixture);
    let report = await verifyPatchedFixture(patch, fixture, sandbox, { workspace: workspace.directory, ...(provisioning ? { dependencyProvisioning: provisioning } : {}) });
    const workspaceDrift = await findWorkspaceContentDrift(workspace, patchContent);
    if (workspaceDrift.length) {
      report = VerificationReportSchema.parse({
        ...report,
        status: 'VERIFICATION_SANDBOX_FAILED',
        warnings: [...report.warnings, `Verification modified tracked source or configuration: ${workspaceDrift.join(', ')}`],
      });
    }
    const passed = report.status === 'VERIFICATION_PASSED';
    const redGreen = evaluateRedGreenVerification({
      verificationId: report.verificationId, repositoryId: input.repo.github_repository_id, baselineSha,
      changeId: input.finding.change_id, expectedRecipeId: verifiedRecipe.recipeId, snapshotEvidence, beforeProof: recipeEvidence.beforeProof, afterProof: recipeEvidence.afterProof,
      patch: { applied: true, patchDigest, targetFiles, sourceDigests, resultingDigests },
      gates: [
        { name: 'build', passed: report.summary.buildPassed, outputDigest: report.steps.find((step) => step.stage === 'BUILD')?.stdoutDigest ?? null },
        { name: 'typecheck', passed: report.summary.typecheckPassed, outputDigest: report.steps.find((step) => step.stage === 'TYPECHECK')?.stdoutDigest ?? null },
        { name: 'test', passed: report.summary.testPassed, outputDigest: report.steps.find((step) => step.stage === 'TEST')?.stdoutDigest ?? null },
      ],
      compatibilityDiffs: recipeEvidence.compatibilityDiffs,
    });
    const redGreenPassed = redGreen.status === 'VERIFICATION_PASSED';
    const proofBundleDigest = digestMigrationProofBundle({ report, snapshotEvidence, beforeProof: recipeEvidence.beforeProof, afterProof: recipeEvidence.afterProof, redGreen });
    const evidence = passed && redGreenPassed ? createVerificationEvidence({
      repositoryId: input.repo.github_repository_id,
      baselineSha,
      changeId: input.finding.change_id,
      patchDigest,
      proofLevel: sandbox instanceof DockerSandbox ? 'EXECUTION_VERIFIED' : 'CONTRACT_VERIFIED',
      patchApplied: true,
      typecheckPassed: passed && report.summary.typecheckPassed,
      testsPassed: passed && report.summary.testPassed,
      contractPassed: passed && patch.validation.every((item) => item.passed),
      verificationId: report.verificationId,
      verificationStatus: report.status,
      verificationReportDigest: proofBundleDigest,
      targetFiles,
      sourceDigests,
      resultingDigests,
    }) : null;
    const wrapper = { schemaVersion: '1.0', migrationId: input.migration.id, repositoryId: input.repo.github_repository_id, baselineSha, patchDigest, targetFiles, sourceDigests, resultingDigests, snapshotEvidence, beforeProof: recipeEvidence.beforeProof, afterProof: recipeEvidence.afterProof, redGreen, report, evidence, failureReasons: passed && redGreenPassed ? [] : [...workspaceDrift.map((file) => `VERIFICATION_WORKSPACE_MUTATED: ${file}`), report.status, ...redGreen.reasonCodes] };
    const db = getDatabase();
    await db.execute('UPDATE migrations SET patch_digest = ?, patch_content = ?, patch_diff = ?, verification_report = ?, status = ? WHERE id = ?', [patchDigest, JSON.stringify(patchContent), patchDiff, JSON.stringify(wrapper), passed && redGreenPassed ? 'verified' : 'verification_failed', input.migration.id]);
    failurePersisted = true;
    if (!passed || !redGreenPassed || !evidence) throw new Error(`VERIFICATION_FAILED: ${report.status}; red-green=${redGreen.status}`);
    return { patchDigest, patchContent, patchDiff: patch.files.map((file) => file.unifiedDiff).join('\n'), evidence, report, wrapper };
  } catch (error: unknown) {
    if (!failurePersisted) {
      await persistVerificationFailure(input, baselineSha, error, attemptedPatch);
    }
    throw error;
  } finally {
    if (workspace) await cleanupPatchWorkspace(workspace);
    if (provisioning) await cleanupProvisionedDependencies(provisioning);
  }
}

async function persistVerificationFailure(input: { migration: MigrationVerificationMigration; repo: MigrationVerificationRepo }, baselineSha: string | undefined, error: unknown, attemptedPatch?: { patchDigest: string; patchContent: Record<string, string>; patchDiff: string; targetFiles: string[]; sourceDigests: Record<string, string>; resultingDigests: Record<string, string> }): Promise<void> {
  const reason = error instanceof Error ? error.message : String(error);
  const status = /VERIFICATION_INCOMPLETE|VERIFICATION_WORKSPACE_(?:FILE|SIZE)_LIMIT|GITHUB_TREE_UNAVAILABLE/.test(reason)
    ? 'verification_unavailable'
    : /Docker exit unavailable|Docker CLI unavailable|VERIFICATION_DOCKER_.*UNAVAILABLE|VERIFICATION_PINNED_IMAGE_UNAVAILABLE/.test(reason)
    ? 'verification_unavailable'
    : 'verification_failed';
  const incomplete = status === 'verification_unavailable' && /VERIFICATION_INCOMPLETE|VERIFICATION_WORKSPACE_(?:FILE|SIZE)_LIMIT|GITHUB_TREE_UNAVAILABLE/.test(reason);
  const report = incomplete ? VerificationReportSchema.parse({
    verificationId: `verification-incomplete-${input.migration.id}`,
    patchId: `patch-${input.migration.id}`,
    fixtureId: `migration-${input.migration.id.replace(/[^a-z0-9-]/gi, '-')}`,
    status: 'VERIFICATION_INCOMPLETE', workspace: 'not-created', steps: [],
    summary: { buildPassed: false, typecheckPassed: false, testPassed: false, statement: 'Required source evidence exceeded available or permitted analysis scope.' },
    environment: { runtime: 'not-started', node: process.version, lifecycleScriptsEnabled: false, inheritedEnvironment: [] },
    networkPolicy: { mode: 'NETWORK_DISABLED', enforced: true },
    resourceLimits: { timeoutMs: 90000, memoryMb: 768, cpu: 'bounded', maxOutputBytes: 65536 },
    artifacts: [], warnings: ['ANALYSIS_INCOMPLETE'], requiresHumanReview: true,
  }) : null;
  const wrapper = {
    schemaVersion: '1.0',
    migrationId: input.migration.id,
    repositoryId: input.repo.github_repository_id,
    baselineSha: baselineSha ?? input.migration.baseline_sha ?? null,
    patchDigest: attemptedPatch?.patchDigest ?? input.migration.patch_digest ?? null,
    targetFiles: attemptedPatch?.targetFiles ?? [],
    sourceDigests: attemptedPatch?.sourceDigests ?? {},
    resultingDigests: attemptedPatch?.resultingDigests ?? {},
    report,
    evidence: null,
    failureReasons: [reason],
    ...(incomplete ? { analysisStatus: 'INCOMPLETE' as const } : {}),
    failedAt: new Date().toISOString(),
  };
  if (attemptedPatch) {
    await getDatabase().execute(`UPDATE migrations SET patch_digest = ?, patch_content = ?, patch_diff = ?, verification_report = ?, status = ? WHERE id = ?`,
      [attemptedPatch.patchDigest, JSON.stringify(attemptedPatch.patchContent), attemptedPatch.patchDiff, JSON.stringify(wrapper), status, input.migration.id]);
  } else {
    await getDatabase().execute('UPDATE migrations SET verification_report = ?, status = ? WHERE id = ?', [JSON.stringify(wrapper), status, input.migration.id]);
  }
}

export function validatePersistedMigrationEvidence(raw: string | null | undefined, expected: { repositoryId: string; baselineSha: string; changeId: string; patchDigest: string }): void {
  readBoundMigrationProof(raw, expected);
}

type MigrationSourceSnapshot = { files: Map<string, string>; discoveredFiles: string[]; skippedFiles: string[]; inaccessibleFiles: string[]; retrievalTruncated: boolean };

async function fetchExactSource(repo: MigrationVerificationRepo, baselineSha: string): Promise<MigrationSourceSnapshot> {
  const installation = await getWorkspaceGitHubInstallation(repo.workspace_id);
  if (!installation) {
    if (process.env.NODE_ENV !== 'test') throw new Error('WORKSPACE_GITHUB_NOT_CONNECTED: Exact source retrieval requires an active GitHub installation.');
    // Use the same deterministic fixture bytes as the offline scan. An
    // ambient developer checkout must never change source digests or evidence
    // locations between local and hosted test runs.
    const files = createSyntheticTestFixtureFiles(repo.name);
    return { files, discoveredFiles: [...files.keys()].sort(), skippedFiles: [], inaccessibleFiles: [], retrievalTruncated: false };
  }
  const config = loadGitHubAppConfig();
  const tokens = new NodeGitHubAppTokenProvider(config, { allowAnyRepository: true });
  const provider = new GitHubAppSourceControlProvider({ ...config, installationId: installation.installationId, repositoryId: repo.github_repository_id, owner: repo.owner, repository: repo.name }, tokens, new FetchGitHubReadTransport());
  const treeEvidence = provider.readTreeWithMetadata ? await provider.readTreeWithMetadata(baselineSha) : undefined;
  const tree = treeEvidence?.paths ?? await provider.readTree(baselineSha);
  const files = new Map<string, string>();
  const selectedFiles = tree.filter(isVerificationWorkspacePath);
  assertVerificationWorkspaceBounds(new Map(selectedFiles.map((file) => [file, ''])));
  const inaccessibleFiles: string[] = [];
  for (const file of selectedFiles) {
    try { files.set(file, await provider.readFile(file, baselineSha)); }
    catch { inaccessibleFiles.push(file); }
    assertVerificationWorkspaceBounds(files);
  }
  return { files, discoveredFiles: tree.sort(), skippedFiles: tree.filter((file) => !selectedFiles.includes(file)).sort(), inaccessibleFiles: inaccessibleFiles.sort(), retrievalTruncated: treeEvidence?.truncated ?? true };
}

async function analyzeMigrationSnapshot(input: {
  files: Map<string, string>; afterFiles: Map<string, string>; sourceSha: string; recipeId: string; changeId: string; providerId: string;
  recipeLimitations: string[];
  registry: Awaited<ReturnType<typeof loadActiveProductionRegistry>>; discoveredFiles: string[]; skippedFiles: string[]; inaccessibleFiles: string[]; retrievalTruncated: boolean;
}): Promise<{ snapshotEvidence: VerificationSnapshotEvidence; beforeProof: CompatibilityResult; afterProof: CompatibilityResult; newlyAffectedChanges: string[]; compatibilityDiffs: Array<{ before: CompatibilityResult; after: CompatibilityResult }> }> {
  const relevantExtension = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
  const safelyExcludedSegment = /^(?:node_modules|\.git)$/i;
  const isSafeNonCode = (file: string): boolean => {
    const basename = file.split('/').at(-1)!.toLowerCase();
    return /\.(?:md|mdown|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|pdf|mp[34]|webm|zip|gz|br)$/i.test(file)
      || /^(?:readme|license|licence|notice|changelog|authors|contributors)(?:\..*)?$/.test(basename)
      || ['.gitignore', '.gitattributes', '.editorconfig'].includes(basename);
  };
  const sourceFiles = input.discoveredFiles.filter((file) => relevantExtension.test(file) && !file.split('/').some((segment) => safelyExcludedSegment.test(segment)));
  const metadataFiles = input.discoveredFiles.filter((file) => /(^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|pnpm-workspace\.yaml|tsconfig(?:\.[^/]+)?\.json)$/.test(file));
  const knownScopeFiles = new Set([...sourceFiles, ...metadataFiles]);
  const unclassifiedFiles = input.discoveredFiles.filter((file) => !knownScopeFiles.has(file)
    && !file.split('/').some((segment) => safelyExcludedSegment.test(segment))
    && !isSafeNonCode(file));
  const unsupportedFiles = input.discoveredFiles.filter((file) => /\.(?:vue|svelte|astro|mdx|html?|dart|py|pyi|go|java|kt|kts|cs|rb|php|rs|swift|m|mm|c|h|cc|cpp|cxx|scala|sc|ex|exs|clj|cljs|fs|fsx|vb|r|R|ipynb|sh|bash|zsh|fish|pl|pm|sql|graphql|gql|sol|elm|wxs|wxml)$/i.test(file)
    && !file.split('/').some((segment) => safelyExcludedSegment.test(segment)));
  const requiredScope = [...new Set([...knownScopeFiles, ...unclassifiedFiles])].sort();
  const safeExclusions = input.discoveredFiles.filter((file) => !requiredScope.includes(file)).map((file) => {
    const segments = file.split('/');
    const reason = segments.some((segment) => /^\.git$/i.test(segment)) ? 'VCS_METADATA' as const
      : segments.some((segment) => /^node_modules$/i.test(segment)) ? 'DEPENDENCY_DIRECTORY' as const
        : 'NON_SOURCE_DOCUMENT_OR_ASSET' as const;
    return { file, reason };
  }).sort((a, b) => a.file.localeCompare(b.file));
  const sourceAvailable = new Set(input.files.keys());
  const missingRequired = requiredScope.filter((file) => !sourceAvailable.has(file));
  const recipeLimitations: string[] = [];
  if (unsupportedFiles.length) recipeLimitations.push('UNSUPPORTED_SOURCE_LANGUAGE_PRESENT');
  if (missingRequired.length) recipeLimitations.push('REQUIRED_SOURCE_UNAVAILABLE');
  if (input.inaccessibleFiles.length) recipeLimitations.push('SOURCE_RETRIEVAL_FAILED');
  if (input.skippedFiles.some((file) => relevantExtension.test(file))) recipeLimitations.push('RELEVANT_SOURCE_EXCLUDED_BY_WORKSPACE_POLICY');
  if (unclassifiedFiles.length) recipeLimitations.push('UNCLASSIFIED_OR_UNSUPPORTED_REPOSITORY_FILES');
  if (input.retrievalTruncated) recipeLimitations.push('GIT_TREE_COMPLETENESS_UNAVAILABLE_OR_TRUNCATED');

  const definition = DISCOVERY_PROVIDERS.find((candidate) => candidate.id === input.providerId);
  const change = input.registry.byChangeId.get(input.changeId);
  if (!definition || !change) throw new Error('COMPATIBILITY_CHANGE_NOT_REGISTERED_FOR_SNAPSHOT');
  const packageName = change.affectedPackages?.find((name) => definition.packageIdentifiers.includes(name)) ?? definition.packageIdentifiers[0] ?? input.providerId;
  const provider = { id: definition.id, packageName, constructorExports: definition.constructorExports ?? [] };
  const sourceSnapshot = RepositorySnapshot.fromMemory(`/verification/${input.providerId}`, new Map(input.files));
  const afterSnapshot = RepositorySnapshot.fromMemory(`/verification/${input.providerId}`, new Map(input.afterFiles));
  const analyzer = new TypeScriptRepositoryAnalyzer();
  // This analyzer is deterministic, read-only, and operates on the in-memory exact-SHA snapshot only.
  const analyze = (snapshot: RepositorySnapshot) => analyzer.analyze(snapshot, provider);
  const [beforeScan, afterScan] = await Promise.all([analyze(sourceSnapshot), analyze(afterSnapshot)]);
  const parserFailures = [...new Set([...beforeScan.diagnostics, ...afterScan.diagnostics]
    .filter((diagnostic) => /SYNTAX|PARSE|INVALID|UNREADABLE|SIZE_LIMIT|LOCKFILE|MANIFEST/i.test(diagnostic.code))
    .map((diagnostic) => diagnostic.file ?? diagnostic.code))].sort();
  const analyzedSourceFiles = [...sourceSnapshot.sources.keys()].sort();
  const analyzerMetadataFiles = metadataFiles.filter((file) => /(^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml)$/.test(file));
  const analyzedFiles = [...new Set([...analyzedSourceFiles, ...analyzerMetadataFiles.filter((file) => input.files.has(file))])].sort();
  if (requiredScope.some((file) => !analyzedFiles.includes(file))) recipeLimitations.push('REQUIRED_SCOPE_NOT_ANALYZED');
  const scanCoverageComplete = beforeScan.coverage.complete && afterScan.coverage.complete
    && beforeScan.coverage.filesAnalyzed === sourceFiles.filter((file) => input.files.has(file)).length
    && afterScan.coverage.filesAnalyzed === sourceFiles.filter((file) => input.afterFiles.has(file)).length;
  if (!scanCoverageComplete) recipeLimitations.push('ANALYZER_COVERAGE_INCOMPLETE');
  if (sourceSnapshot.diagnostics.length || afterSnapshot.diagnostics.length) recipeLimitations.push('SNAPSHOT_SANITIZATION_OR_ANALYZER_DIAGNOSTICS');
  if (beforeScan.coverage.limitations.length || afterScan.coverage.limitations.length) recipeLimitations.push('STATIC_ANALYSIS_LIMITATIONS_PREVENT_ABSENCE_PROOF');

  const versionFor = (scan: typeof beforeScan, changeId: string): { declaredVersion: string | null; resolvedVersion: string | null; source: 'installed' | 'lockfile' | 'declared-exact' | 'unknown' } => {
    const activeChange = input.registry.byChangeId.get(changeId);
    const pkg = activeChange?.affectedPackages?.find((name) => definition.packageIdentifiers.includes(name)) ?? packageName;
    const dependency = scan.dependencies.find((item) => item.packageName === pkg);
    const resolution = dependency?.versionResolution;
    return {
      declaredVersion: dependency?.declarations.find((entry) => entry.section === 'dependencies' || entry.section === 'devDependencies')?.range ?? null,
      resolvedVersion: resolution?.version ?? dependency?.installedVersion ?? dependency?.lockedVersion ?? null,
      source: resolution?.source ?? (dependency?.installedVersion ? 'installed' : dependency?.lockedVersion ? 'lockfile' : 'unknown'),
    };
  };
  const targetVersion = versionFor(beforeScan, input.changeId);
  const versionEvidenceSufficient = change.affectedVersionRange
    ? Boolean(targetVersion.resolvedVersion && (targetVersion.source === 'lockfile' || targetVersion.source === 'installed'))
    : Boolean(targetVersion.resolvedVersion || targetVersion.declaredVersion || !change.affectedPackages?.length);
  if (!versionEvidenceSufficient) recipeLimitations.push('DEPENDENCY_VERSION_EVIDENCE_INSUFFICIENT');
  const usagePackage = change.affectedPackages?.find((name) => definition.packageIdentifiers.includes(name)) ?? packageName;
  const toUsages = (scan: typeof beforeScan) => scan.usages.map((usage) => usageFindingToCompatibilityUsage(usage, usagePackage));
  const evaluateAll = (scan: typeof beforeScan): Map<string, CompatibilityResult> => {
    const byChange = new Map<string, CompatibilityResult>();
    for (const reviewedChange of input.registry.byProvider.get(input.providerId) ?? []) {
      const version = versionFor(scan, reviewedChange.changeId);
      byChange.set(reviewedChange.changeId, evaluateRegisteredCompatibility({
        providerId: input.providerId, packageName: usagePackage,
        declaredVersion: version.declaredVersion, resolvedVersion: version.resolvedVersion,
        versionSource: version.source,
        versionConfidence: version.resolvedVersion ? 'exact' : version.declaredVersion ? 'declared-only' : 'unknown',
        usages: toUsages(scan), completeEvidence: scan.coverage.complete,
      }, input.registry, reviewedChange.changeId));
    }
    return byChange;
  };
  const beforeResults = evaluateAll(beforeScan);
  const afterResults = evaluateAll(afterScan);
  const beforeProof = beforeResults.get(input.changeId);
  const afterProof = afterResults.get(input.changeId);
  if (!beforeProof || !afterProof) throw new Error('COMPATIBILITY_PROOF_MISSING');
  const newlyAffectedChanges = [...afterResults].filter(([id, result]) => result.status === 'AFFECTED' && beforeResults.get(id)?.status !== 'AFFECTED').map(([id]) => id).sort();
  const compatibilityDiffs = [...afterResults].flatMap(([id, after]) => {
    const before = beforeResults.get(id);
    return before && before.status === 'NOT_AFFECTED' && after.status !== 'NOT_AFFECTED' ? [{ before, after }] : [];
  });
  const dependencyEvidence: VerificationSnapshotEvidence['dependencyEvidence'] = versionEvidenceSufficient ? 'SUFFICIENT' : 'INSUFFICIENT';
  const limitations = [...new Set([...input.recipeLimitations, ...beforeScan.coverage.limitations, ...afterScan.coverage.limitations])].sort();
  const unresolvedLimitations = [...new Set(recipeLimitations)].sort();
  const completeness: VerificationSnapshotEvidence['completeness'] =
    input.retrievalTruncated || input.inaccessibleFiles.length || missingRequired.length || unsupportedFiles.length || parserFailures.length || unresolvedLimitations.length
      ? 'INCOMPLETE' : 'COMPLETE';
  const snapshotEvidence = VerificationSnapshotEvidenceSchema.parse({
    sourceSha: input.sourceSha, recipeId: input.recipeId, requiredScope, safeExclusions,
    discoveredFiles: [...input.discoveredFiles].sort(), retrievedFiles: [...input.files.keys()].sort(), analyzedFiles,
    skippedFiles: [...new Set([...input.skippedFiles, ...unsupportedFiles])].sort(),
    inaccessibleFiles: input.inaccessibleFiles, parserFailures, retrievalTruncated: input.retrievalTruncated,
    dependencyEvidence,
    dependencyVersions: beforeScan.dependencies.map((dependency) => ({
      packageName: dependency.packageName,
      manifest: dependency.manifest,
      declaredVersion: dependency.declarations[0]?.range ?? null,
      resolvedVersion: dependency.versionResolution?.version ?? dependency.installedVersion ?? dependency.lockedVersion ?? null,
      versionSource: dependency.versionResolution?.source ?? (dependency.installedVersion ? 'installed' : dependency.lockedVersion ? 'lockfile' : 'unknown'),
      lockfile: dependency.lockfile,
    })),
    limitations, unresolvedLimitations, completeness,
  });
  return { snapshotEvidence, beforeProof, afterProof, newlyAffectedChanges, compatibilityDiffs };
}

function inferSymbolColumn(source: string, lineNumber: number, symbol: string): number | undefined {
  const line = source.split('\n')[lineNumber - 1] ?? '';
  const index = line.indexOf(symbol);
  return index >= 0 ? index + 1 : undefined;
}

function buildPlanningInput(finding: MigrationVerificationFinding, repository: string, change: PlanningInput['change']): PlanningInput {
  const parsedEvidence = JSON.parse(finding.evidence) as Array<{ detail?: string }>;
  const reasonCodes = JSON.parse(finding.reason_codes) as string[];
  const impactId = `impact:${finding.usage_id}`;
  return { change, repository, analysisDigest: digest(finding.id), impacts: [{ usageId: finding.usage_id, changeId: finding.change_id, symbol: finding.symbol, location: { file: finding.file_path, start: { line: finding.line_number, column: 1 }, end: { line: finding.line_number, column: 50 } }, reason: finding.reason, confidence: finding.confidence, versionAssessment: 'unknown', reasonCodes }], evidence: [{ id: `change:${change.id}`, kind: 'change', label: `Reviewed change record ${change.id}.`, changeId: change.id }, { id: impactId, kind: 'impact', label: `${finding.symbol} affected at ${finding.file_path}:${finding.line_number}`, changeId: change.id, symbol: finding.symbol }, ...parsedEvidence.map((item, index) => ({ id: `${impactId}:${index}`, kind: 'impact' as const, label: item.detail ?? 'Evidence item', changeId: change.id }))], facts: [{ id: `fact:change:${change.id}`, kind: 'change', statement: `Change record ${change.id} is official and reviewed.`, evidenceIds: [`change:${change.id}`] }, { id: `fact:operation:${finding.usage_id}`, kind: 'operation', statement: `Affected operation: ${finding.symbol}.`, evidenceIds: [impactId] }, { id: `fact:location:${finding.usage_id}`, kind: 'location', statement: `Location: ${finding.file_path}:${finding.line_number}`, evidenceIds: [impactId] }], snippets: finding.source_snippet ? [{ evidenceId: impactId, file: finding.file_path, startLine: Math.max(1, finding.line_number - 2), endLine: finding.line_number + 2, text: finding.source_snippet, redacted: false }] : [], warnings: [], unresolvedQuestions: [], migrationInstructions: change.migrationInstructions ?? [], bounds: { maxSnippetLines: 24, maxSnippetChars: 12_000, maxTotalChars: 64_000 }, sourceDigest: digest(finding.source_snippet ?? '') };
}

import { createVerificationEvidence } from '@apiproof/core';
import type { VerificationReport } from '@apiproof/shared';
import { digestMigrationProofBundle } from '../../apps/web/src/lib/server/migration-proof.js';

/**
 * Creates schema-valid test contract evidence for persistence-boundary tests.
 * The gates are fixture data; this helper does not execute Docker or claim a
 * real repository migration was verified.
 */
export function signedUnitProof(input: {
  repositoryId?: string;
  baselineSha?: string;
  changeId?: string;
  providerId?: string;
  sourceFile?: string;
  proofLevel?: 'CONTRACT_VERIFIED' | 'EXECUTION_VERIFIED';
} = {}) {
  const repositoryId = input.repositoryId ?? 'unit-repository';
  const baselineSha = input.baselineSha ?? 'a'.repeat(40);
  const changeId = input.changeId ?? 'unit-change';
  const providerId = input.providerId ?? 'unit';
  const sourceFile = input.sourceFile ?? 'src/index.ts';
  const recipeId = `migration/${providerId}/${changeId}/v1`;
  const verificationId = `unit-verification-${repositoryId}-${changeId}`;
  const patchDigest = 'b'.repeat(64);
  const sourceDigest = 'c'.repeat(64);
  const resultingDigest = 'd'.repeat(64);
  const report: VerificationReport = {
    verificationId, patchId: `patch-${changeId}`, fixtureId: `fixture-${changeId}`, status: 'VERIFICATION_PASSED', workspace: 'unit-workspace',
    steps: (['INSTALL', 'BUILD', 'TYPECHECK', 'TEST'] as const).map((stage) => ({ stage, status: 'PASSED' as const, exitCode: 0, durationMs: 1, stdout: '', stderr: '', stdoutDigest: null, stderrDigest: null, stdoutTruncated: false, stderrTruncated: false })),
    summary: { buildPassed: true, typecheckPassed: true, testPassed: true, statement: 'Unit contract fixture; no runtime execution is claimed.' },
    environment: { runtime: 'unit', node: 'unit', lifecycleScriptsEnabled: false, inheritedEnvironment: [] },
    networkPolicy: { mode: 'NETWORK_DISABLED', enforced: true }, resourceLimits: { timeoutMs: 90000, memoryMb: 768, maxOutputBytes: 65536, cpu: 'bounded' }, artifacts: [], warnings: [], requiresHumanReview: true,
  };
  const snapshotEvidence = {
    sourceSha: baselineSha, recipeId, requiredScope: [sourceFile], safeExclusions: [], discoveredFiles: [sourceFile], retrievedFiles: [sourceFile], analyzedFiles: [sourceFile],
    skippedFiles: [], inaccessibleFiles: [], parserFailures: [], retrievalTruncated: false, dependencyEvidence: 'SUFFICIENT' as const,
    dependencyVersions: [], limitations: ['Test-only contract evidence; it does not assert production analyzer coverage.'], unresolvedLimitations: [], completeness: 'COMPLETE' as const,
  };
  const beforeProof = { providerId, changeId, status: 'AFFECTED' as const, proofDigest: '1'.repeat(64) };
  const afterProof = { providerId, changeId, status: 'NOT_AFFECTED' as const, proofDigest: '2'.repeat(64) };
  const redGreen = {
    verificationId, repositoryId, baselineSha, changeId,
    before: { status: 'AFFECTED' as const, proofDigest: beforeProof.proofDigest },
    patch: { applied: true, patchDigest, targetFiles: [sourceFile], sourceDigests: { [sourceFile]: sourceDigest }, resultingDigests: { [sourceFile]: resultingDigest } },
    after: { status: 'NOT_AFFECTED' as const, proofDigest: afterProof.proofDigest }, snapshotEvidence,
    gates: [{ name: 'build' as const, passed: true, outputDigest: null }, { name: 'typecheck' as const, passed: true, outputDigest: null }, { name: 'test' as const, passed: true, outputDigest: null }],
    status: 'VERIFICATION_PASSED' as const, reasonCodes: ['RED_GREEN_PROVEN'], evidenceDigest: '3'.repeat(64), requiresHumanReview: true as const,
  };
  const proofBundleDigest = digestMigrationProofBundle({ report, snapshotEvidence, beforeProof, afterProof, redGreen });
  const evidence = createVerificationEvidence({
    repositoryId, baselineSha, changeId, patchDigest, proofLevel: input.proofLevel ?? 'CONTRACT_VERIFIED', patchApplied: true,
    typecheckPassed: true, testsPassed: true, contractPassed: true, verificationId, verificationStatus: report.status,
    verificationReportDigest: proofBundleDigest, targetFiles: [sourceFile], sourceDigests: { [sourceFile]: sourceDigest }, resultingDigests: { [sourceFile]: resultingDigest },
  });
  return { baselineSha, patchDigest, report, snapshotEvidence, beforeProof, afterProof, redGreen, evidence };
}

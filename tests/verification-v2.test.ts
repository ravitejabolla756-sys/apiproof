import { describe, expect, it } from 'vitest';
import { evaluateCompatibility } from '@apiproof/analyzers';
import { evaluateRedGreenVerification, type CompatibilityUsage } from '@apiproof/shared';
import { COMPATIBILITY_FIXTURES } from './fixtures/compatibility-fixtures.js';

const usage = (overrides: Partial<CompatibilityUsage> = {}): CompatibilityUsage => ({
  id: 'u1', providerId: 'openai', packageName: 'openai', operation: 'chat.completions.create', parameter: 'functions', evidenceKind: 'sdk', confidence: 0.98, static: true,
  location: { file: 'src/chat.ts', line: 12, column: 3, symbol: 'client.chat.completions.create' }, ...overrides,
});
const proof = (changed: Partial<CompatibilityUsage> = {}) => evaluateCompatibility({ providerId: 'openai', packageName: 'openai', resolvedVersion: '4.2.0', usages: [usage(changed)], completeEvidence: true }, COMPATIBILITY_FIXTURES[0], { compatibilityProviders: new Set(['openai']) });
const gates = [{ name: 'build' as const, passed: true, outputDigest: 'a'.repeat(64) }, { name: 'typecheck' as const, passed: true, outputDigest: 'b'.repeat(64) }, { name: 'test' as const, passed: true, outputDigest: 'c'.repeat(64) }] as const;
const snapshot = (overrides: Record<string, unknown> = {}) => ({ sourceSha: 'd'.repeat(64), recipeId: 'migration/openai/fixture-openai-parameter/v1', requiredScope: ['src/chat.ts'], safeExclusions: [], discoveredFiles: ['src/chat.ts'], retrievedFiles: ['src/chat.ts'], analyzedFiles: ['src/chat.ts'], skippedFiles: [], inaccessibleFiles: [], parserFailures: [], retrievalTruncated: false, dependencyEvidence: 'SUFFICIENT', dependencyVersions: [{ packageName: 'openai', manifest: 'package.json', declaredVersion: '^4.2.0', resolvedVersion: '4.2.0', versionSource: 'lockfile', lockfile: 'pnpm-lock.yaml' }], limitations: [], unresolvedLimitations: [], completeness: 'COMPLETE', ...overrides });
const base = (overrides: Record<string, unknown> = {}) => ({ verificationId: 'verify-1', repositoryId: 'repo-1', baselineSha: 'd'.repeat(64), changeId: 'fixture-openai-parameter', expectedRecipeId: 'migration/openai/fixture-openai-parameter/v1', beforeProof: proof(), afterProof: proof({ id: 'u2', operation: 'embeddings.create', parameter: undefined }), snapshotEvidence: snapshot(), patch: { applied: true, patchDigest: 'e'.repeat(64), targetFiles: ['src/chat.ts'], sourceDigests: { 'src/chat.ts': 'f'.repeat(64) }, resultingDigests: { 'src/chat.ts': '0'.repeat(64) } }, gates, ...overrides });

describe('provider-neutral red/green verification', () => {
  it('passes only when before, patch, after, and all gates are proven', () => {
    const result = evaluateRedGreenVerification(base() as never);
    expect(result.status).toBe('VERIFICATION_PASSED');
    expect(result.before.status).toBe('AFFECTED');
    expect(result.after.status).toBe('NOT_AFFECTED');
    expect(result.patch.targetFiles).toEqual(['src/chat.ts']);
    expect(result.evidenceDigest).toHaveLength(64);
    expect(result.requiresHumanReview).toBe(true);
  });

  it('fails closed when compatibility remains affected or a gate fails', () => {
    const result = evaluateRedGreenVerification(base({ afterProof: proof(), gates: [{ name: 'build', passed: false, outputDigest: null }, gates[1], gates[2]] }) as never);
    expect(result.status).toBe('VERIFICATION_FAILED');
    expect(result.reasonCodes).toContain('AFTER_COMPATIBILITY_NOT_CLEARED');
    expect(result.reasonCodes).toContain('VERIFICATION_GATE_FAILED');
  });

  it('requires exact target-file digest binding and preserves repository identity', () => {
    const result = evaluateRedGreenVerification(base({ repositoryId: 'repo-2', patch: { ...base().patch, sourceDigests: {} } }) as never);
    expect(result.status).toBe('VERIFICATION_FAILED');
    expect(result.reasonCodes).toContain('TARGET_DIGEST_BINDING_MISMATCH');
    expect(result.repositoryId).toBe('repo-2');
  });

  it('uses NEEDS_REVIEW for proof identity mismatch rather than claiming failure is proven', () => {
    const result = evaluateRedGreenVerification(base({ changeId: 'other-change' }) as never);
    expect(result.status).toBe('VERIFICATION_NEEDS_REVIEW');
    expect(result.reasonCodes).toContain('PROOF_CHANGE_MISMATCH');
  });

  it('returns VERIFICATION_INCOMPLETE for malformed snapshot evidence, including when proofs mismatch', () => {
    const result = evaluateRedGreenVerification(base({ snapshotEvidence: { sourceSha: 'not-a-sha' }, changeId: 'different-change' }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('SNAPSHOT_EVIDENCE_INVALID');
  });

  it('accepts the repository Git SHA-1 identity used by the live pipeline', () => {
    const sha = 'a'.repeat(40);
    const result = evaluateRedGreenVerification(base({ baselineSha: sha, snapshotEvidence: snapshot({ sourceSha: sha }) }) as never);
    expect(result.status).toBe('VERIFICATION_PASSED');
    expect(result.baselineSha).toBe(sha);
  });

  it('marks an incomplete snapshot incomplete even when no after finding is present', () => {
    const result = evaluateRedGreenVerification(base({ snapshotEvidence: snapshot({ completeness: 'INCOMPLETE', inaccessibleFiles: ['src/other.ts'], limitations: ['relevant source unavailable'] }) }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('ANALYSIS_INCOMPLETE');
  });

  it('rejects truncated retrieval, parser failures, and commit mismatch', () => {
    for (const evidence of [
      snapshot({ completeness: 'INCOMPLETE', retrievalTruncated: true, limitations: ['tree truncated'] }),
      snapshot({ completeness: 'INCOMPLETE', parserFailures: ['src/chat.ts'], limitations: ['parser failed'] }),
      snapshot({ sourceSha: 'c'.repeat(64) }),
    ]) {
      const result = evaluateRedGreenVerification(base({ snapshotEvidence: evidence }) as never);
      expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    }
  });

  it('fails closed when dependency evidence is insufficient or analysis failed', () => {
    const insufficient = evaluateRedGreenVerification(base({
      snapshotEvidence: snapshot({ completeness: 'INCOMPLETE', dependencyEvidence: 'INSUFFICIENT', dependencyVersions: [], unresolvedLimitations: ['DEPENDENCY_VERSION_EVIDENCE_INSUFFICIENT'] }),
    }) as never);
    expect(insufficient.status).toBe('VERIFICATION_INCOMPLETE');

    const failed = evaluateRedGreenVerification(base({
      snapshotEvidence: snapshot({ completeness: 'FAILED', dependencyEvidence: 'UNAVAILABLE', dependencyVersions: [], unresolvedLimitations: ['ANALYSIS_EXECUTION_FAILED'] }),
    }) as never);
    expect(failed.status).toBe('VERIFICATION_INCOMPLETE');
    expect(failed.reasonCodes).toContain('ANALYSIS_INCOMPLETE');
  });

  it('rejects a snapshot whose recipe identity differs from the verified recipe', () => {
    const result = evaluateRedGreenVerification(base({ snapshotEvidence: snapshot({ recipeId: 'migration/openai/another-change/v1' }) }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('SNAPSHOT_RECIPE_MISMATCH');
  });

  it('requires every recipe-scoped source to be analyzed and rejects residual incompatibility', () => {
    const missing = evaluateRedGreenVerification(base({ snapshotEvidence: snapshot({ requiredScope: ['src/chat.ts', 'src/wrapper.ts'], completeness: 'INCOMPLETE', limitations: ['required source missing'] }) }) as never);
    expect(missing.status).toBe('VERIFICATION_INCOMPLETE');
    const remaining = evaluateRedGreenVerification(base({ afterProof: proof() }) as never);
    expect(remaining.status).toBe('VERIFICATION_FAILED');
    expect(remaining.reasonCodes).toContain('AFTER_COMPATIBILITY_NOT_CLEARED');
  });

  it('rejects an affected operation whose file is outside the retrieved analysis scope', () => {
    const result = evaluateRedGreenVerification(base({
      snapshotEvidence: snapshot({ requiredScope: ['src/chat.ts'], retrievedFiles: ['src/chat.ts'], analyzedFiles: ['src/chat.ts'] }),
      beforeProof: proof({ id: 'outside', location: { file: 'src/unretrieved.ts', line: 4, column: 2 } }),
    }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('AFFECTED_SOURCE_OUTSIDE_SNAPSHOT');
  });

  it('rejects a newly introduced incompatibility in another reviewed change', () => {
    const result = evaluateRedGreenVerification(base({
      compatibilityDiffs: [{ before: proof({ operation: 'embeddings.create', parameter: undefined }), after: proof() }],
    }) as never);
    expect(result.status).toBe('VERIFICATION_FAILED');
    expect(result.reasonCodes).toContain('NEW_INCOMPATIBILITY_AFTER_PATCH');
  });

  it('allows safely excluded unrelated documentation while preserving complete source scope', () => {
    const result = evaluateRedGreenVerification(base({
      snapshotEvidence: snapshot({ discoveredFiles: ['README.md', 'docs/architecture.md', 'src/chat.ts'], safeExclusions: [{ file: 'README.md', reason: 'NON_SOURCE_DOCUMENT_OR_ASSET' }, { file: 'docs/architecture.md', reason: 'NON_SOURCE_DOCUMENT_OR_ASSET' }], skippedFiles: ['README.md', 'docs/architecture.md'] }),
    }) as never);
    expect(result.status).toBe('VERIFICATION_PASSED');
  });

  it('rejects discovered source files silently omitted from recipe scope', () => {
    const result = evaluateRedGreenVerification(base({
      snapshotEvidence: snapshot({ discoveredFiles: ['src/chat.ts', 'src/unrelated-looking.ts'], skippedFiles: ['src/unrelated-looking.ts'] }),
    }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('SNAPSHOT_EVIDENCE_INVALID');
  });

  it('requires patch targets within the retrieved analyzed recipe scope', () => {
    const patch = { ...base().patch, targetFiles: ['src/unretrieved.ts'], sourceDigests: { 'src/unretrieved.ts': 'f'.repeat(64) }, resultingDigests: { 'src/unretrieved.ts': '0'.repeat(64) } };
    const result = evaluateRedGreenVerification(base({ patch }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('AFFECTED_SOURCE_OUTSIDE_SNAPSHOT');
  });

  it('rejects contradictory complete evidence that marks a required source as skipped', () => {
    const result = evaluateRedGreenVerification(base({
      snapshotEvidence: snapshot({ skippedFiles: ['src/chat.ts'] }),
    }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('SNAPSHOT_EVIDENCE_INVALID');
  });

  it('treats an analysis resource limit as incomplete', () => {
    const result = evaluateRedGreenVerification(base({
      snapshotEvidence: snapshot({ completeness: 'INCOMPLETE', retrievalTruncated: true, limitations: ['Repository source budget reached'], unresolvedLimitations: ['VERIFICATION_RESOURCE_LIMIT_REACHED'] }),
    }) as never);
    expect(result.status).toBe('VERIFICATION_INCOMPLETE');
    expect(result.reasonCodes).toContain('ANALYSIS_INCOMPLETE');
  });
});

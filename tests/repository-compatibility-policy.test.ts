import { describe, expect, it } from 'vitest';
import { runProductizationScan } from '@apiproof/analyzers';
import { evaluateRepositoryCompatibilityPolicy, RepositoryCompatibilityPolicySchema } from '@apiproof/shared';
import { boundedProductizationProjection, parseBoundedProductizationProjection } from '../apps/web/src/lib/server/productization-persistence.js';

describe('repository compatibility policy', () => {
  const policy = RepositoryCompatibilityPolicySchema.parse({
    schemaVersion: 1,
    requiredProviders: ['stripe'],
    blockOnSeverity: ['high', 'critical'],
  });

  it('passes only when required provider evidence exists and analysis is complete', () => {
    const result = evaluateRepositoryCompatibilityPolicy({ policy, analysisComplete: true, discoveredProviderIds: ['stripe'], results: [] });
    expect(result.status).toBe('PASS');
    expect(result.blockingReasons).toEqual([]);
    expect(result.policyDigest).toMatch(/^[a-f0-9]{64}$/);
  });

  it('fails closed for incomplete analysis and missing required providers', () => {
    const result = evaluateRepositoryCompatibilityPolicy({ policy, analysisComplete: false, discoveredProviderIds: [], results: [] });
    expect(result.status).toBe('FAIL');
    expect(result.blockingReasons).toEqual(['ANALYSIS_INCOMPLETE', 'REQUIRED_PROVIDER_MISSING']);
    expect(result.missingProviders).toEqual(['stripe']);
  });

  it('blocks affected findings at the configured severity without removing them from scan output', () => {
    const result = evaluateRepositoryCompatibilityPolicy({
      policy,
      analysisComplete: true,
      discoveredProviderIds: ['stripe'],
      results: [{ status: 'AFFECTED', severity: 'critical' }, { status: 'NOT_AFFECTED', severity: 'critical' }, { status: 'AFFECTED', severity: 'medium' }],
    });
    expect(result.status).toBe('FAIL');
    expect(result.blockingReasons).toEqual(['BLOCKING_COMPATIBILITY_FINDING']);
    expect(result.blockingFindings).toBe(1);
  });

  it('requires review when compatibility evidence is inconclusive', () => {
    const result = evaluateRepositoryCompatibilityPolicy({ policy, analysisComplete: true, discoveredProviderIds: ['stripe'], results: [{ status: 'NEEDS_REVIEW' }] });
    expect(result.status).toBe('FAIL');
    expect(result.blockingReasons).toContain('COMPATIBILITY_REQUIRES_REVIEW');
    expect(result.reviewRequired).toBe(1);
  });

  it('rejects unknown fields, duplicate providers and malformed policy versions', () => {
    expect(() => RepositoryCompatibilityPolicySchema.parse({ schemaVersion: 1, requiredProviders: ['stripe', 'stripe'], blockOnSeverity: [] })).toThrow();
    expect(() => RepositoryCompatibilityPolicySchema.parse({ schemaVersion: 1, ignored: true })).toThrow();
    expect(() => RepositoryCompatibilityPolicySchema.parse({ schemaVersion: 2 })).toThrow();
  });

  it('preserves policy result and completeness in the bounded customer scan projection', async () => {
    const scan = await runProductizationScan({
      repositoryId: 'policy-projection-fixture',
      baselineSha: 'a'.repeat(40),
      scanId: 'policy-projection-scan',
      files: { 'package.json': '{"dependencies":{"stripe":"^12.0.0"}}' },
      snapshotComplete: false,
      policy,
    });
    const projection = boundedProductizationProjection(scan);
    expect(projection.analysisComplete).toBe(false);
    expect(projection.policyEvaluation).toMatchObject({ status: 'FAIL', blockingReasons: expect.arrayContaining(['ANALYSIS_INCOMPLETE']) });
    expect(parseBoundedProductizationProjection({ productization: projection })).toMatchObject({ analysisComplete: false, policyEvaluation: { status: 'FAIL' } });
  });
});

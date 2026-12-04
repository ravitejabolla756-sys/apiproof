import { describe, expect, it } from 'vitest';
import { buildRepositoryUsageGraph, buildRepositoryUsageGraphIndex, planIncrementalAnalysis, summarizeIncrementalLookupComplexity, type NormalizedUsageIR } from '@apiproof/shared';

const usage = (overrides: Partial<NormalizedUsageIR> = {}): NormalizedUsageIR => ({
  id: 'usage-1', language: 'typescript', providerId: 'openai', packageName: 'openai', declaredVersion: '^4.0.0', resolvedVersion: '4.2.0', versionSource: 'lockfile', versionConfidence: 'exact', operation: 'chat.completions.create', resource: 'chat', method: 'create', parameters: ['model'], responseFields: [], authEvidence: [], dynamic: false, location: { file: 'src/ai.ts', line: 10, column: 1, symbol: 'client.chat.completions.create' }, confidence: 0.99, evidence: [{ kind: 'sdk-call', detail: 'chat.completions.create', file: 'src/ai.ts', line: 10, provenance: 'static-source' }], ...overrides,
});

const graph = () => buildRepositoryUsageGraph({ repositoryId: 'repo-1', baselineSha: 'a'.repeat(64), files: [{ path: 'src/ai.ts', digest: 'b'.repeat(64), kind: 'source' }, { path: 'pnpm-lock.yaml', digest: 'c'.repeat(64), kind: 'lockfile' }], usageIR: [usage(), usage({ id: 'usage-2', providerId: 'twilio', packageName: 'twilio', operation: 'messages.create', location: { file: 'src/sms.ts', line: 4, column: 1, symbol: 'client.messages.create' } })], compatibilityResults: [] });

describe('incremental usage graph', () => {
  it('builds deterministic repository-to-usage indexes without duplicating source rules', () => {
    const result = graph();
    expect(result.repositoryId).toBe('repo-1');
    expect(result.baselineSha).toBe('a'.repeat(64));
    expect(result.usages.map((item) => item.usageId)).toEqual(['usage-1', 'usage-2']);
    expect(result.files.map((file) => file.path)).toEqual(['pnpm-lock.yaml', 'src/ai.ts']);
  });

  it('selects changed-file usage nodes and preserves unaffected providers', () => {
    const result = planIncrementalAnalysis({ graph: graph(), changedFiles: ['src/ai.ts'] });
    expect(result.reanalyzeFiles).toEqual(['src/ai.ts']);
    expect(result.impactedUsageIds).toEqual(['usage-1']);
    expect(result.reasonCodes).toContain('CHANGED_FILES');
  });

  it('keeps default planning equivalent to an explicitly indexed plan', () => {
    const snapshot = graph();
    const input = { graph: snapshot, changedFiles: ['src/ai.ts'], changedProviderIds: ['openai'] };
    const index = buildRepositoryUsageGraphIndex(snapshot);

    expect(planIncrementalAnalysis(input)).toEqual(planIncrementalAnalysis({ ...input, index }));
    expect(summarizeIncrementalLookupComplexity(snapshot, input, index)).toEqual(summarizeIncrementalLookupComplexity(snapshot, input));
  });

  it('reanalyzes a newly added source file absent from the baseline graph and invalidates prior change matches', () => {
    const baseline = graph();
    const withPriorChange = {
      ...baseline,
      changes: [{ changeId: 'existing-change', providerId: 'openai', usageIds: ['usage-1'], resultIds: ['result-1'] }],
    };
    const result = planIncrementalAnalysis({ graph: withPriorChange, changedFiles: ['src/new.ts'] });
    expect(result.reanalyzeFiles).toContain('src/new.ts');
    expect(result.reevaluateChangeIds).toContain('existing-change');
    expect(result.reusableChangeIds).not.toContain('existing-change');
    expect(result.reasonCodes).toContain('ALL_CHANGES_REEVALUATED_FOR_SOURCE_CHANGE');
    for (const newFile of ['src/new.pyi', 'src/new.py', 'src/new.go', 'src/new.java', 'src/new.kt', 'src/new.cs', 'src/new.mts', 'src/new.jsx']) {
      const languagePlan = planIncrementalAnalysis({ graph: withPriorChange, changedFiles: [newFile] });
      expect(languagePlan.reanalyzeFiles).toContain(newFile);
      expect(languagePlan.reusableChangeIds).not.toContain('existing-change');
    }
  });

  it('selects package-dependent usages when lockfile state changes', () => {
    const result = planIncrementalAnalysis({ graph: graph(), changedFiles: ['pnpm-lock.yaml'], changedDependencyPackages: ['openai'] });
    expect(result.impactedUsageIds).toEqual(['usage-1']);
    expect(result.reanalyzeFiles).toEqual(['src/ai.ts']);
  });

  it('selects provider state changes and is stable regardless of input order', () => {
    const first = planIncrementalAnalysis({ graph: graph(), changedFiles: ['src/sms.ts', 'src/ai.ts'], changedProviderIds: ['twilio', 'openai'] });
    const second = planIncrementalAnalysis({ graph: graph(), changedFiles: ['src/ai.ts', 'src/sms.ts'], changedProviderIds: ['openai', 'twilio'] });
    expect(first).toEqual(second);
    expect(first.impactedUsageIds).toEqual(['usage-1', 'usage-2']);
  });

  it('builds deterministic indexes for file, package, provider, and change lookups', () => {
    const index = buildRepositoryUsageGraphIndex(graph());
    expect(index.byFile.get('src/ai.ts')).toEqual(['usage-1']);
    expect(index.byPackage.get('openai')).toEqual(['usage-1']);
    expect(index.byProvider.get('twilio')).toEqual(['usage-2']);
    expect(index.byUsageId.get('usage-1')?.providerId).toBe('openai');
    expect(index.repositoryId).toBe('repo-1');
    expect(index.baselineSha).toBe('a'.repeat(64));
  });

  it('rejects a supplied index built from another repository, baseline, or graph snapshot', () => {
    const baseline = graph();
    const index = buildRepositoryUsageGraphIndex(baseline);
    expect(() => planIncrementalAnalysis({ graph: { ...baseline, repositoryId: 'repo-2' }, changedFiles: ['src/ai.ts'], index })).toThrow('USAGE_GRAPH_INDEX_MISMATCH');
    expect(() => planIncrementalAnalysis({ graph: { ...baseline, baselineSha: 'f'.repeat(64) }, changedFiles: ['src/ai.ts'], index })).toThrow('USAGE_GRAPH_INDEX_MISMATCH');
    expect(() => planIncrementalAnalysis({ graph: { ...baseline, usages: baseline.usages.map((item) => ({ ...item, file: 'src/other.ts' })) }, changedFiles: ['src/ai.ts'], index })).toThrow('USAGE_GRAPH_INDEX_MISMATCH');
  });

  it('reports indexed candidate work instead of provider-by-node comparisons', () => {
    const result = summarizeIncrementalLookupComplexity(graph(), { changedFiles: [], changedProviderIds: ['openai'] });
    expect(result.strategy).toBe('indexed');
    expect(result.candidateUsageNodes).toBe(1);
    expect(result.naiveProviderComparisons).toBe(2);
    expect(result.indexedLookups).toBe(1);
  });

  it('rejects duplicate usage identities instead of producing ambiguous graph edges', () => {
    expect(() => buildRepositoryUsageGraph({ repositoryId: 'repo-1', baselineSha: 'a'.repeat(64), files: [], usageIR: [usage(), usage()] })).toThrow('USAGE_GRAPH_DUPLICATE_USAGE_ID');
  });

  it('sorts compatibility results deterministically regardless of input order', () => {
    const compatibilityResult = (changeId: string) => ({
      providerId: 'openai', changeId, status: 'NEEDS_REVIEW' as const, providerName: 'OpenAI', packageName: 'openai',
      declaredVersion: null, resolvedVersion: null, versionSource: 'unknown' as const, versionConfidence: 'unknown' as const,
      changeTitle: changeId, changeType: 'method_removed' as const, officialSourceUrl: 'https://example.invalid/source',
      publishedAt: null, effectiveAt: null, removalAt: null, versionAssessment: 'unknown' as const, matchedUsages: [],
      usageAssessment: 'uncertain' as const, exactFile: null, exactLine: null, exactSymbol: null, matchedParameter: null,
      matchedModel: null, matchedEndpoint: null, evidence: [], proofEvidence: [], reasonCodes: ['fixture'],
      officialSourceReference: 'https://example.invalid/source', confidence: 0.5, evidenceCoverage: 'partial' as const,
      recommendedNextAction: 'MANUAL_REVIEW' as const, migrationAvailable: false, verificationAvailable: false,
      reviewStatus: 'reviewed' as const, provenance: 'synthetic' as const,
    });
    const base = { repositoryId: 'repo-1', baselineSha: 'a'.repeat(64), files: [], usageIR: [] };
    const first = buildRepositoryUsageGraph({ ...base, compatibilityResults: [compatibilityResult('change-b'), compatibilityResult('change-a')] });
    const second = buildRepositoryUsageGraph({ ...base, compatibilityResults: [compatibilityResult('change-a'), compatibilityResult('change-b')] });
    expect(first).toEqual(second);
  });
});

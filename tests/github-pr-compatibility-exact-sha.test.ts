import { describe, expect, it } from 'vitest';
import { evaluateExactShaPullRequestCompatibility } from '../apps/web/src/lib/server/github-pr-compatibility.js';

const BASE = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const HEAD = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const OTHER = 'cccccccccccccccccccccccccccccccccccccccc';

const finding = {
  findingId: 'finding-exact-sha',
  filePath: 'src/client.ts',
  provider: 'openai',
  severity: 'high' as const,
  confidence: 0.9,
  evidenceCoverage: 'complete' as const,
  staticEvidence: true,
};

describe('exact-SHA PR compatibility contract', () => {
  it('binds the advisory to one repository/base/head snapshot and remains write-free', () => {
    const result = evaluateExactShaPullRequestCompatibility({
      repositoryId: 'github-repo-1',
      baseSha: BASE,
      headSha: HEAD,
      scannedBaseSha: BASE,
      expectedHeadSha: HEAD,
      changedFiles: ['src/client.ts'],
      findings: [finding],
      environment: { APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY: 'true' },
    });
    expect(result).toMatchObject({
      verified: true,
      repositoryId: 'github-repo-1',
      baseSha: BASE,
      headSha: HEAD,
      changedFindingIds: ['finding-exact-sha'],
      writesPerformed: false,
      evidenceBoundTo: { repositoryId: 'github-repo-1', baseSha: BASE, headSha: HEAD },
    });
  });

  it('keeps the valid snapshot contract advisory-only when the feature is disabled', () => {
    const result = evaluateExactShaPullRequestCompatibility({
      repositoryId: 'github-repo-1',
      baseSha: BASE,
      headSha: HEAD,
      scannedBaseSha: BASE,
      changedFiles: ['src/client.ts'],
      findings: [finding],
      environment: { APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY: 'false' },
    });
    expect(result).toMatchObject({ verified: false, enabled: false, changedFindingIds: [], advisories: [], writesPerformed: false });
  });

  it.each([
    ['stale baseline', { scannedBaseSha: OTHER }, 'PR_COMPATIBILITY_BASELINE_STALE'],
    ['stale head', { expectedHeadSha: OTHER }, 'PR_COMPATIBILITY_HEAD_STALE'],
    ['unchanged snapshot', { headSha: BASE }, 'PR_COMPATIBILITY_SNAPSHOT_UNCHANGED'],
    ['invalid base', { baseSha: 'not-a-sha' }, 'PR_COMPATIBILITY_BASE_SHA_INVALID'],
  ])('rejects %s before producing compatibility evidence', (_label, overrides, error) => {
    expect(() => evaluateExactShaPullRequestCompatibility({
      repositoryId: 'github-repo-1',
      baseSha: BASE,
      headSha: HEAD,
      scannedBaseSha: BASE,
      changedFiles: ['src/client.ts'],
      findings: [finding],
      ...overrides,
    })).toThrow(error);
  });
});

import { calculateProviderRiskScore } from './provider-risk-score.js';

export type PullRequestCompatibilityFinding = {
  findingId: string;
  filePath: string;
  provider: string;
  severity: 'low' | 'medium' | 'high' | 'critical';
  confidence: number;
  evidenceCoverage: 'complete' | 'partial' | 'insufficient';
  staticEvidence: boolean;
  effectiveAt?: string | null;
};

export type PullRequestCompatibilityAdvisory = {
  enabled: boolean;
  changedFindingIds: string[];
  advisories: Array<PullRequestCompatibilityFinding & { riskScore: number; riskBand: string }>;
  writesPerformed: false;
};

export type ExactShaPullRequestCompatibility = PullRequestCompatibilityAdvisory & {
  verified: boolean;
  repositoryId: string;
  baseSha: string;
  headSha: string;
  evidenceBoundTo: {
    repositoryId: string;
    baseSha: string;
    headSha: string;
  };
};

const COMMIT_SHA = /^[a-f0-9]{40}$/i;

function requireCommitSha(value: string, label: string): string {
  const normalized = value.trim().toLowerCase();
  if (!COMMIT_SHA.test(normalized)) throw new Error(`PR_COMPATIBILITY_${label.toUpperCase()}_SHA_INVALID`);
  return normalized;
}

/**
 * Offline PR advisory projection. It accepts already-authorized scan evidence
 * and changed paths; it cannot call GitHub, create checks, or write a PR.
 */
export function evaluatePullRequestCompatibilityAdvisory(input: {
  changedFiles: readonly string[];
  findings: readonly PullRequestCompatibilityFinding[];
  environment?: NodeJS.ProcessEnv;
  now?: Date;
}): PullRequestCompatibilityAdvisory {
  const enabled = input.environment?.APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY === 'true';
  const changed = new Set(input.changedFiles);
  const advisories = enabled
    ? input.findings
      .filter((finding) => changed.has(finding.filePath))
      .map((finding) => {
        const risk = calculateProviderRiskScore({ ...finding, ...(input.now ? { now: input.now } : {}) });
        return { ...finding, riskScore: risk.score, riskBand: risk.band };
      })
    : [];
  return { enabled, changedFindingIds: advisories.map((finding) => finding.findingId), advisories, writesPerformed: false };
}

/**
 * Strict offline compatibility contract. The caller must bind changed files
 * and findings to one exact repository/base/head snapshot. This function does
 * not retrieve a diff, call GitHub, publish checks, create a PR, or write a
 * repository; those remain separate approved capabilities.
 */
export function evaluateExactShaPullRequestCompatibility(input: {
  repositoryId: string;
  baseSha: string;
  headSha: string;
  scannedBaseSha: string;
  expectedHeadSha?: string;
  changedFiles: readonly string[];
  findings: readonly PullRequestCompatibilityFinding[];
  environment?: NodeJS.ProcessEnv;
  now?: Date;
}): ExactShaPullRequestCompatibility {
  if (!input.repositoryId.trim()) throw new Error('PR_COMPATIBILITY_REPOSITORY_REQUIRED');
  const baseSha = requireCommitSha(input.baseSha, 'base');
  const headSha = requireCommitSha(input.headSha, 'head');
  const scannedBaseSha = requireCommitSha(input.scannedBaseSha, 'scanned_base');
  if (baseSha === headSha) throw new Error('PR_COMPATIBILITY_SNAPSHOT_UNCHANGED');
  if (scannedBaseSha !== baseSha) throw new Error('PR_COMPATIBILITY_BASELINE_STALE');
  if (input.expectedHeadSha !== undefined && requireCommitSha(input.expectedHeadSha, 'expected_head') !== headSha) {
    throw new Error('PR_COMPATIBILITY_HEAD_STALE');
  }
  if (input.changedFiles.some((filePath) => !filePath.trim() || filePath.includes('\0'))) {
    throw new Error('PR_COMPATIBILITY_CHANGED_FILE_INVALID');
  }

  const advisory = evaluatePullRequestCompatibilityAdvisory(input);
  return {
    ...advisory,
    verified: advisory.enabled,
    repositoryId: input.repositoryId,
    baseSha,
    headSha,
    evidenceBoundTo: { repositoryId: input.repositoryId, baseSha, headSha },
  };
}

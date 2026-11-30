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

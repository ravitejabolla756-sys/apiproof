export type ProviderRiskScoreInput = {
  severity: 'low' | 'medium' | 'high' | 'critical';
  confidence: number;
  evidenceCoverage: 'complete' | 'partial' | 'insufficient';
  staticEvidence: boolean;
  effectiveAt?: string | null;
  now?: Date;
};

export type ProviderRiskScore = {
  score: number;
  band: 'low' | 'medium' | 'high' | 'critical';
  factors: string[];
};

const SEVERITY_WEIGHT: Record<ProviderRiskScoreInput['severity'], number> = { low: 10, medium: 30, high: 60, critical: 85 };

/** Deterministic advisory prioritization; it never changes finding status. */
export function calculateProviderRiskScore(input: ProviderRiskScoreInput): ProviderRiskScore {
  const confidence = Math.max(0, Math.min(1, input.confidence));
  let score = SEVERITY_WEIGHT[input.severity] * (0.65 + confidence * 0.35);
  const factors = [`severity:${input.severity}`, `confidence:${confidence.toFixed(2)}`];
  if (input.evidenceCoverage === 'complete') score += 8;
  if (input.evidenceCoverage === 'insufficient') score -= 15;
  if (input.evidenceCoverage !== 'partial') factors.push(`evidence:${input.evidenceCoverage}`);
  if (!input.staticEvidence) {
    score -= 10;
    factors.push('dynamic-evidence:review-required');
  }
  if (input.effectiveAt) {
    const effective = Date.parse(`${input.effectiveAt}T00:00:00.000Z`);
    const now = (input.now ?? new Date()).getTime();
    if (Number.isFinite(effective) && effective <= now) {
      score += 10;
      factors.push('sunset:overdue');
    }
  }
  const bounded = Math.max(0, Math.min(100, Math.round(score)));
  const band = bounded >= 80 ? 'critical' : bounded >= 60 ? 'high' : bounded >= 30 ? 'medium' : 'low';
  return { score: bounded, band, factors };
}

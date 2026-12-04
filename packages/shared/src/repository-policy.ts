import { createHash } from 'node:crypto';
import { z } from 'zod';
import { CompatibilitySeveritySchema, type CompatibilityResult } from './compatibility.js';
import { AnalysisError } from './errors.js';

const ProviderId = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/);

/** Repository policy can set a blocking bar, but can never hide scan findings or relax evidence requirements. */
export const RepositoryCompatibilityPolicySchema = z.strictObject({
  schemaVersion: z.literal(1),
  requiredProviders: z.array(ProviderId).max(100).default([]),
  blockOnSeverity: z.array(CompatibilitySeveritySchema).max(4).default(['high', 'critical']),
}).superRefine((policy, ctx) => {
  if (new Set(policy.requiredProviders).size !== policy.requiredProviders.length) ctx.addIssue({ code: 'custom', path: ['requiredProviders'], message: 'Provider IDs must be unique.' });
  if (new Set(policy.blockOnSeverity).size !== policy.blockOnSeverity.length) ctx.addIssue({ code: 'custom', path: ['blockOnSeverity'], message: 'Severities must be unique.' });
});
export type RepositoryCompatibilityPolicy = z.infer<typeof RepositoryCompatibilityPolicySchema>;

export const RepositoryPolicyEvaluationSchema = z.strictObject({
  status: z.enum(['PASS', 'FAIL']),
  policyDigest: z.string().regex(/^[a-f0-9]{64}$/),
  blockingReasons: z.array(z.enum(['ANALYSIS_INCOMPLETE', 'REQUIRED_PROVIDER_MISSING', 'BLOCKING_COMPATIBILITY_FINDING', 'COMPATIBILITY_REQUIRES_REVIEW'])),
  blockingFindings: z.number().int().nonnegative(),
  reviewRequired: z.number().int().nonnegative(),
  missingProviders: z.array(ProviderId),
});
export type RepositoryPolicyEvaluation = z.infer<typeof RepositoryPolicyEvaluationSchema>;

export function evaluateRepositoryCompatibilityPolicy(input: {
  policy: RepositoryCompatibilityPolicy;
  analysisComplete: boolean;
  discoveredProviderIds: readonly string[];
  results: readonly Pick<CompatibilityResult, 'status' | 'severity'>[];
}): RepositoryPolicyEvaluation {
  const policy = RepositoryCompatibilityPolicySchema.parse(input.policy);
  const digest = createHash('sha256').update(JSON.stringify({
    schemaVersion: policy.schemaVersion,
    requiredProviders: [...policy.requiredProviders].sort(),
    blockOnSeverity: [...policy.blockOnSeverity].sort(),
  })).digest('hex');
  const discovered = new Set(input.discoveredProviderIds);
  const missingProviders = policy.requiredProviders.filter((provider) => !discovered.has(provider)).sort();
  const threshold = new Set(policy.blockOnSeverity);
  const blockingFindings = input.results.filter((result) => result.status === 'AFFECTED' && (result.severity === undefined || threshold.has(result.severity))).length;
  const reviewRequired = input.results.filter((result) => result.status === 'NEEDS_REVIEW').length;
  const blockingReasons: RepositoryPolicyEvaluation['blockingReasons'] = [];
  if (!input.analysisComplete) blockingReasons.push('ANALYSIS_INCOMPLETE');
  if (missingProviders.length) blockingReasons.push('REQUIRED_PROVIDER_MISSING');
  if (blockingFindings) blockingReasons.push('BLOCKING_COMPATIBILITY_FINDING');
  if (reviewRequired) blockingReasons.push('COMPATIBILITY_REQUIRES_REVIEW');
  return RepositoryPolicyEvaluationSchema.parse({
    status: blockingReasons.length ? 'FAIL' : 'PASS', policyDigest: digest, blockingReasons,
    blockingFindings, reviewRequired, missingProviders,
  });
}

export const REPOSITORY_COMPATIBILITY_POLICY_PATH = '.apiproof/compatibility-policy.json';

/** Removes policy metadata from source inputs before parsing and returns its strict validated value. */
export function takeRepositoryCompatibilityPolicy(files: Map<string, string>): RepositoryCompatibilityPolicy | undefined {
  const content = files.get(REPOSITORY_COMPATIBILITY_POLICY_PATH);
  files.delete(REPOSITORY_COMPATIBILITY_POLICY_PATH);
  if (content === undefined) return undefined;
  if (new TextEncoder().encode(content).byteLength > 16_384) throw new AnalysisError('INVALID_REPOSITORY_POLICY', 'Repository compatibility policy is invalid or exceeds its size limit.');
  try { return RepositoryCompatibilityPolicySchema.parse(JSON.parse(content)); }
  catch { throw new AnalysisError('INVALID_REPOSITORY_POLICY', 'Repository compatibility policy is invalid or exceeds its size limit.'); }
}

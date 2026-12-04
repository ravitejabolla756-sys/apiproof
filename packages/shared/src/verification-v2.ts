import crypto from 'node:crypto';
import { z } from 'zod';
import { CompatibilityResultSchema, CompatibilityStatusSchema } from './compatibility.js';
import { Digest } from './patching.js';

export const RedGreenVerificationStatusSchema = z.enum(['VERIFICATION_PASSED', 'VERIFICATION_INCOMPLETE', 'VERIFICATION_FAILED', 'VERIFICATION_NEEDS_REVIEW']);
export type RedGreenVerificationStatus = z.infer<typeof RedGreenVerificationStatusSchema>;

export const VerificationSnapshotCompletenessSchema = z.enum(['COMPLETE', 'INCOMPLETE', 'FAILED']);
export type VerificationSnapshotCompleteness = z.infer<typeof VerificationSnapshotCompletenessSchema>;
const VerificationDependencyEvidenceSchema = z.strictObject({
  packageName: z.string().min(1),
  manifest: z.string().min(1),
  declaredVersion: z.string().nullable(),
  resolvedVersion: z.string().nullable(),
  versionSource: z.enum(['installed', 'lockfile', 'declared-exact', 'unknown']),
  lockfile: z.string().nullable(),
});
export const VerificationSnapshotEvidenceSchema = z.strictObject({
  sourceSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  recipeId: z.string().min(1),
  requiredScope: z.array(z.string().min(1)).min(1),
  safeExclusions: z.array(z.strictObject({ file: z.string().min(1), reason: z.enum(['VCS_METADATA', 'DEPENDENCY_DIRECTORY', 'NON_SOURCE_DOCUMENT_OR_ASSET']) })),
  discoveredFiles: z.array(z.string().min(1)),
  retrievedFiles: z.array(z.string().min(1)),
  analyzedFiles: z.array(z.string().min(1)),
  skippedFiles: z.array(z.string().min(1)),
  inaccessibleFiles: z.array(z.string().min(1)),
  parserFailures: z.array(z.string().min(1)),
  retrievalTruncated: z.boolean(),
  dependencyEvidence: z.enum(['SUFFICIENT', 'INSUFFICIENT', 'UNAVAILABLE']),
  dependencyVersions: z.array(VerificationDependencyEvidenceSchema),
  limitations: z.array(z.string().min(1)),
  unresolvedLimitations: z.array(z.string().min(1)),
  completeness: VerificationSnapshotCompletenessSchema,
}).superRefine((snapshot, ctx) => {
  if (snapshot.completeness === 'COMPLETE' && (snapshot.retrievalTruncated || snapshot.parserFailures.length || snapshot.inaccessibleFiles.length || snapshot.dependencyEvidence !== 'SUFFICIENT' || snapshot.unresolvedLimitations.length)) {
    ctx.addIssue({ code: 'custom', message: 'A complete snapshot cannot contain unresolved analysis gaps.' });
  }
  if (snapshot.completeness === 'FAILED' && snapshot.unresolvedLimitations.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'A failed snapshot must identify at least one unresolved analysis failure.' });
  }
  const required = new Set(snapshot.requiredScope);
  const skipped = new Set(snapshot.skippedFiles);
  const observed = new Set(snapshot.analyzedFiles);
  const retrieved = new Set(snapshot.retrievedFiles);
  const discovered = new Set(snapshot.discoveredFiles);
  const exclusions = new Set(snapshot.safeExclusions.map(({ file }) => file));
  if (snapshot.safeExclusions.some(({ file }) => !discovered.has(file))) ctx.addIssue({ code: 'custom', message: 'Safely excluded files must be present in the discovered repository inventory.' });
  if (snapshot.safeExclusions.some(({ file }) => required.has(file))) ctx.addIssue({ code: 'custom', message: 'A file cannot be both required and safely excluded.' });
  if (snapshot.retrievedFiles.some((file) => !discovered.has(file))) ctx.addIssue({ code: 'custom', message: 'Retrieved files must be present in the discovered repository inventory.' });
  if (snapshot.analyzedFiles.some((file) => !retrieved.has(file))) ctx.addIssue({ code: 'custom', message: 'Analyzed files must be present in the retrieved snapshot.' });
  if (snapshot.completeness === 'COMPLETE' && [...required].some((file) => !retrieved.has(file))) ctx.addIssue({ code: 'custom', message: 'A complete snapshot must retrieve every required file.' });
  if (snapshot.completeness === 'COMPLETE' && [...required].some((file) => !observed.has(file))) ctx.addIssue({ code: 'custom', message: 'A complete snapshot must analyze every required file.' });
  if (snapshot.completeness === 'COMPLETE' && [...required].some((file) => skipped.has(file))) ctx.addIssue({ code: 'custom', message: 'A complete snapshot cannot mark a required file as skipped.' });
  if (snapshot.completeness === 'COMPLETE' && [...discovered].some((file) => !required.has(file) && !exclusions.has(file))) ctx.addIssue({ code: 'custom', message: 'Every discovered file outside recipe scope needs an explicit safe-exclusion reason.' });
});
export type VerificationSnapshotEvidence = z.infer<typeof VerificationSnapshotEvidenceSchema>;

const GateSchema = z.strictObject({ name: z.enum(['build', 'typecheck', 'test']), passed: z.boolean(), outputDigest: Digest.nullable() });
const SnapshotSchema = z.strictObject({ status: CompatibilityStatusSchema, proofDigest: Digest });
const RepositoryCommitShaSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i);

export const RedGreenVerificationResultSchema = z.strictObject({
  verificationId: z.string().min(1), repositoryId: z.string().min(1), baselineSha: RepositoryCommitShaSchema, changeId: z.string().min(1),
  before: SnapshotSchema, patch: z.strictObject({ applied: z.boolean(), patchDigest: Digest, targetFiles: z.array(z.string().min(1)).min(1), sourceDigests: z.record(z.string(), Digest), resultingDigests: z.record(z.string(), Digest) }),
  after: SnapshotSchema, snapshotEvidence: VerificationSnapshotEvidenceSchema, gates: z.array(GateSchema).length(3), status: RedGreenVerificationStatusSchema,
  reasonCodes: z.array(z.string()).min(1), evidenceDigest: Digest, requiresHumanReview: z.literal(true),
});
export type RedGreenVerificationResult = z.infer<typeof RedGreenVerificationResultSchema>;

function digest(value: unknown): string {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function sameKeys(values: Record<string, string>, targets: readonly string[]): boolean {
  return Object.keys(values).sort().join('\n') === [...targets].sort().join('\n');
}

/** Evaluates red/green evidence only; it never runs commands or applies a patch. */
export function evaluateRedGreenVerification(input: {
  verificationId: string; repositoryId: string; baselineSha: string; changeId: string;
  expectedRecipeId: string;
  snapshotEvidence: unknown;
  compatibilityDiffs?: readonly { before: unknown; after: unknown }[];
  beforeProof: unknown; afterProof: unknown; patch: { applied: boolean; patchDigest: string; targetFiles: readonly string[]; sourceDigests: Readonly<Record<string, string>>; resultingDigests: Readonly<Record<string, string>> };
  gates: readonly [{ name: 'build'; passed: boolean; outputDigest: string | null }, { name: 'typecheck'; passed: boolean; outputDigest: string | null }, { name: 'test'; passed: boolean; outputDigest: string | null }];
}): RedGreenVerificationResult {
  const before = CompatibilityResultSchema.parse(input.beforeProof);
  const after = CompatibilityResultSchema.parse(input.afterProof);
  const snapshot = VerificationSnapshotEvidenceSchema.safeParse(input.snapshotEvidence);
  const reasons: string[] = [];
  if (!snapshot.success) reasons.push('SNAPSHOT_EVIDENCE_INVALID');
  else {
    if (snapshot.data.sourceSha !== input.baselineSha) reasons.push('SNAPSHOT_COMMIT_MISMATCH');
    if (snapshot.data.recipeId !== input.expectedRecipeId) reasons.push('SNAPSHOT_RECIPE_MISMATCH');
    if (snapshot.data.completeness !== 'COMPLETE') reasons.push('ANALYSIS_INCOMPLETE');
    if (before.resolvedVersion === null && before.versionAssessment !== 'not-constrained') reasons.push('DEPENDENCY_VERSION_UNPROVEN');
    const affectedUsages = new Set(before.matchedUsages.map((usage) => usage.location.file));
    const afterUsages = new Set(after.matchedUsages.map((usage) => usage.location.file));
    const analyzed = new Set(snapshot.data.analyzedFiles);
    const retrieved = new Set(snapshot.data.retrievedFiles);
    if ([...affectedUsages, ...afterUsages, ...input.patch.targetFiles].some((file) => !analyzed.has(file) || !retrieved.has(file) || !snapshot.data.requiredScope.includes(file))) reasons.push('AFFECTED_SOURCE_OUTSIDE_SNAPSHOT');
  }
  if (before.providerId !== after.providerId || before.changeId !== after.changeId || before.changeId !== input.changeId) reasons.push('PROOF_CHANGE_MISMATCH');
  if (before.status !== 'AFFECTED') reasons.push('BEFORE_NOT_AFFECTED');
  if (after.status !== 'NOT_AFFECTED') reasons.push('AFTER_COMPATIBILITY_NOT_CLEARED');
  for (const diff of input.compatibilityDiffs ?? []) {
    const beforeDiff = CompatibilityResultSchema.parse(diff.before);
    const afterDiff = CompatibilityResultSchema.parse(diff.after);
    if (beforeDiff.providerId !== afterDiff.providerId || beforeDiff.changeId !== afterDiff.changeId) reasons.push('COMPATIBILITY_DIFF_IDENTITY_MISMATCH');
    else if (beforeDiff.status === 'NOT_AFFECTED' && afterDiff.status !== 'NOT_AFFECTED') reasons.push('NEW_INCOMPATIBILITY_AFTER_PATCH');
  }
  if (!input.patch.applied) reasons.push('PATCH_NOT_APPLIED');
  if (!input.patch.targetFiles.length) reasons.push('TARGET_FILES_MISSING');
  if (!sameKeys(input.patch.sourceDigests, input.patch.targetFiles) || !sameKeys(input.patch.resultingDigests, input.patch.targetFiles)) reasons.push('TARGET_DIGEST_BINDING_MISMATCH');
  if (input.gates.some((gate) => !gate.passed)) reasons.push('VERIFICATION_GATE_FAILED');
  const incompleteReasons = new Set(['SNAPSHOT_EVIDENCE_INVALID','SNAPSHOT_COMMIT_MISMATCH','SNAPSHOT_RECIPE_MISMATCH','ANALYSIS_INCOMPLETE','DEPENDENCY_VERSION_UNPROVEN','AFFECTED_SOURCE_OUTSIDE_SNAPSHOT']);
  const status: RedGreenVerificationStatus = reasons.length === 0 ? 'VERIFICATION_PASSED' : reasons.some((reason) => incompleteReasons.has(reason)) ? 'VERIFICATION_INCOMPLETE' : reasons.includes('PROOF_CHANGE_MISMATCH') ? 'VERIFICATION_NEEDS_REVIEW' : 'VERIFICATION_FAILED';
  const beforeSnapshot = { status: before.status, proofDigest: digest(before) };
  const afterSnapshot = { status: after.status, proofDigest: digest(after) };
  const patch = { applied: input.patch.applied, patchDigest: input.patch.patchDigest, targetFiles: [...input.patch.targetFiles], sourceDigests: { ...input.patch.sourceDigests }, resultingDigests: { ...input.patch.resultingDigests } };
  const snapshotEvidence = snapshot.success ? snapshot.data : { sourceSha: input.baselineSha, recipeId: 'unavailable', requiredScope: ['<scope-unproven>'], safeExclusions: [], discoveredFiles: [], retrievedFiles: [], analyzedFiles: [], skippedFiles: [], inaccessibleFiles: [], parserFailures: [], retrievalTruncated: true, dependencyEvidence: 'UNAVAILABLE' as const, dependencyVersions: [], limitations: ['SNAPSHOT_EVIDENCE_INVALID'], unresolvedLimitations: ['SNAPSHOT_EVIDENCE_INVALID'], completeness: 'FAILED' as const };
  const evidenceDigest = digest({ repositoryId: input.repositoryId, baselineSha: input.baselineSha, changeId: input.changeId, before: beforeSnapshot, patch, after: afterSnapshot, snapshotEvidence, gates: input.gates, status, reasonCodes: reasons.length ? reasons : ['RED_GREEN_PROVEN'] });
  return RedGreenVerificationResultSchema.parse({ verificationId: input.verificationId, repositoryId: input.repositoryId, baselineSha: input.baselineSha, changeId: input.changeId,
    before: beforeSnapshot, patch, after: afterSnapshot, snapshotEvidence, gates: input.gates, status, reasonCodes: reasons.length ? reasons : ['RED_GREEN_PROVEN'], evidenceDigest, requiresHumanReview: true });
}

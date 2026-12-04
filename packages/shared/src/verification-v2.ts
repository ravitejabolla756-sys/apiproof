import crypto from 'node:crypto';
import { z } from 'zod';
import { CompatibilityResultSchema, CompatibilityStatusSchema } from './compatibility.js';
import { Digest } from './patching.js';

export const RedGreenVerificationStatusSchema = z.enum(['VERIFICATION_PASSED', 'VERIFICATION_INCOMPLETE', 'VERIFICATION_FAILED', 'VERIFICATION_NEEDS_REVIEW']);
export type RedGreenVerificationStatus = z.infer<typeof RedGreenVerificationStatusSchema>;

export const VerificationSnapshotCompletenessSchema = z.enum(['COMPLETE', 'INCOMPLETE', 'FAILED']);
export type VerificationSnapshotCompleteness = z.infer<typeof VerificationSnapshotCompletenessSchema>;
export const VerificationSnapshotEvidenceSchema = z.strictObject({
  sourceSha: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
  recipeId: z.string().min(1),
  requiredScope: z.array(z.string().min(1)).min(1),
  retrievedFiles: z.array(z.string().min(1)),
  analyzedFiles: z.array(z.string().min(1)),
  skippedFiles: z.array(z.string().min(1)),
  inaccessibleFiles: z.array(z.string().min(1)),
  parserFailures: z.array(z.string().min(1)),
  retrievalTruncated: z.boolean(),
  dependencyEvidence: z.enum(['SUFFICIENT', 'INSUFFICIENT', 'UNAVAILABLE']),
  limitations: z.array(z.string().min(1)),
  completeness: VerificationSnapshotCompletenessSchema,
}).superRefine((snapshot, ctx) => {
  if (snapshot.completeness === 'COMPLETE' && (snapshot.retrievalTruncated || snapshot.parserFailures.length || snapshot.inaccessibleFiles.length || snapshot.dependencyEvidence !== 'SUFFICIENT' || snapshot.limitations.length)) {
    ctx.addIssue({ code: 'custom', message: 'A complete snapshot cannot contain unresolved analysis gaps.' });
  }
  const required = new Set(snapshot.requiredScope);
  const observed = new Set(snapshot.analyzedFiles);
  if (snapshot.completeness === 'COMPLETE' && [...required].some((file) => !observed.has(file))) ctx.addIssue({ code: 'custom', message: 'A complete snapshot must analyze every required file.' });
});
export type VerificationSnapshotEvidence = z.infer<typeof VerificationSnapshotEvidenceSchema>;

const GateSchema = z.strictObject({ name: z.enum(['build', 'typecheck', 'test']), passed: z.boolean(), outputDigest: Digest.nullable() });
const SnapshotSchema = z.strictObject({ status: CompatibilityStatusSchema, proofDigest: Digest });

export const RedGreenVerificationResultSchema = z.strictObject({
  verificationId: z.string().min(1), repositoryId: z.string().min(1), baselineSha: Digest, changeId: z.string().min(1),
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
  snapshotEvidence: unknown;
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
    if (snapshot.data.completeness !== 'COMPLETE') reasons.push('ANALYSIS_INCOMPLETE');
    if (before.resolvedVersion === null && before.versionAssessment !== 'not-constrained') reasons.push('DEPENDENCY_VERSION_UNPROVEN');
    const affectedUsages = new Set(before.matchedUsages.map((usage) => usage.location.file));
    const analyzed = new Set(snapshot.data.analyzedFiles);
    if ([...affectedUsages].some((file) => !analyzed.has(file))) reasons.push('AFFECTED_SOURCE_OUTSIDE_SNAPSHOT');
  }
  if (before.providerId !== after.providerId || before.changeId !== after.changeId || before.changeId !== input.changeId) reasons.push('PROOF_CHANGE_MISMATCH');
  if (before.status !== 'AFFECTED') reasons.push('BEFORE_NOT_AFFECTED');
  if (after.status !== 'NOT_AFFECTED') reasons.push('AFTER_COMPATIBILITY_NOT_CLEARED');
  if (!input.patch.applied) reasons.push('PATCH_NOT_APPLIED');
  if (!input.patch.targetFiles.length) reasons.push('TARGET_FILES_MISSING');
  if (!sameKeys(input.patch.sourceDigests, input.patch.targetFiles) || !sameKeys(input.patch.resultingDigests, input.patch.targetFiles)) reasons.push('TARGET_DIGEST_BINDING_MISMATCH');
  if (input.gates.some((gate) => !gate.passed)) reasons.push('VERIFICATION_GATE_FAILED');
  const incompleteReasons = new Set(['SNAPSHOT_EVIDENCE_INVALID','SNAPSHOT_COMMIT_MISMATCH','ANALYSIS_INCOMPLETE','DEPENDENCY_VERSION_UNPROVEN','AFFECTED_SOURCE_OUTSIDE_SNAPSHOT']);
  const status: RedGreenVerificationStatus = reasons.length === 0 ? 'VERIFICATION_PASSED' : reasons.includes('PROOF_CHANGE_MISMATCH') ? 'VERIFICATION_NEEDS_REVIEW' : reasons.some((reason) => incompleteReasons.has(reason)) ? 'VERIFICATION_INCOMPLETE' : 'VERIFICATION_FAILED';
  const beforeSnapshot = { status: before.status, proofDigest: digest(before) };
  const afterSnapshot = { status: after.status, proofDigest: digest(after) };
  const patch = { applied: input.patch.applied, patchDigest: input.patch.patchDigest, targetFiles: [...input.patch.targetFiles], sourceDigests: { ...input.patch.sourceDigests }, resultingDigests: { ...input.patch.resultingDigests } };
  const snapshotEvidence = snapshot.success ? snapshot.data : { sourceSha: input.baselineSha, recipeId: 'unavailable', requiredScope: [], retrievedFiles: [], analyzedFiles: [], skippedFiles: [], inaccessibleFiles: [], parserFailures: [], retrievalTruncated: true, dependencyEvidence: 'UNAVAILABLE' as const, limitations: ['SNAPSHOT_EVIDENCE_INVALID'], completeness: 'FAILED' as const };
  const evidenceDigest = digest({ repositoryId: input.repositoryId, baselineSha: input.baselineSha, changeId: input.changeId, before: beforeSnapshot, patch, after: afterSnapshot, snapshotEvidence, gates: input.gates, status, reasonCodes: reasons.length ? reasons : ['RED_GREEN_PROVEN'] });
  return RedGreenVerificationResultSchema.parse({ verificationId: input.verificationId, repositoryId: input.repositoryId, baselineSha: input.baselineSha, changeId: input.changeId,
    before: beforeSnapshot, patch, after: afterSnapshot, snapshotEvidence, gates: input.gates, status, reasonCodes: reasons.length ? reasons : ['RED_GREEN_PROVEN'], evidenceDigest, requiresHumanReview: true });
}

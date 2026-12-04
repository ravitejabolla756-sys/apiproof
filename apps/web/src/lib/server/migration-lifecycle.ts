export type MigrationLifecycleState =
  | 'Migration Planned'
  | 'Verification Pending'
  | 'Verification Passed'
  | 'Verification Incomplete'
  | 'Verification Failed'
  | 'Verification Unavailable'
  | 'Draft PR Created'
  | 'Pull Request Open'
  | 'Pull Request Closed'
  | 'Pull Request Merged'
  | 'Pull Request State Unavailable';

import { readBoundMigrationProof } from './migration-proof.js';

function hasExecutionVerifiedEvidence(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length === 0) return false;
  try {
    return readBoundMigrationProof(raw).evidence.proofLevel === 'EXECUTION_VERIFIED';
  } catch {
    return false;
  }
}

/**
 * Converts persisted lifecycle data into customer-facing wording.
 * A legacy `verified` status is intentionally treated as pending unless the
 * persisted report contains execution-bound proof. The database status alone
 * is not evidence that the four gates ran.
 */
export function getMigrationLifecycleState(input: {
  status?: string | null;
  verificationJobStatus?: string | null;
  verificationReport?: string | null;
  hasPullRequest?: boolean;
  pullRequestState?: string | null;
}): MigrationLifecycleState {
  if (input.hasPullRequest) {
    switch (input.pullRequestState) {
      case 'draft': return 'Draft PR Created';
      case 'open': return 'Pull Request Open';
      case 'closed': return 'Pull Request Closed';
      case 'merged': return 'Pull Request Merged';
      default: return 'Pull Request State Unavailable';
    }
  }
  if (input.verificationJobStatus === 'pending' || input.verificationJobStatus === 'processing') return 'Verification Pending';
  if (input.verificationJobStatus === 'execution_unavailable') return 'Verification Unavailable';
  if (input.status === 'pr_created') return 'Pull Request State Unavailable';
  if (input.status === 'verification_unavailable' && hasIncompleteAnalysis(input.verificationReport)) return 'Verification Incomplete';
  if (input.status === 'verification_failed') return 'Verification Failed';
  if (input.status === 'verification_unavailable') return 'Verification Unavailable';
  if (input.status === 'verified' && hasExecutionVerifiedEvidence(input.verificationReport)) {
    return 'Verification Passed';
  }
  if (input.status === 'planned' || input.status === 'verified') return 'Verification Pending';
  return 'Migration Planned';
}

function hasIncompleteAnalysis(raw: unknown): boolean {
  if (typeof raw !== 'string' || raw.length === 0) return false;
  try {
    const wrapper = JSON.parse(raw) as { report?: { status?: unknown }; snapshotEvidence?: { completeness?: unknown }; analysisStatus?: unknown };
    return wrapper.report?.status === 'VERIFICATION_INCOMPLETE'
      || wrapper.snapshotEvidence?.completeness === 'INCOMPLETE'
      || wrapper.analysisStatus === 'INCOMPLETE';
  } catch {
    return false;
  }
}

export function hasExecutionVerifiedMigrationEvidence(raw: unknown): boolean {
  return hasExecutionVerifiedEvidence(raw);
}

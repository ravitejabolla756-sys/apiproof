import type { FindingLifecycleState } from '../finding-lifecycle.js';

export type FindingWorkflowIdentity = {
  workspaceId: string;
  actorUserId: string;
  sessionId: string;
  findingId: string;
};

export type FindingWorkflowSuppressionKind = 'false_positive' | 'risk_accepted' | 'snoozed';
export type FindingWorkflowTargetState = 'acknowledged' | 'remediating' | 'reopened';

export type FindingWorkflowChange = { expectedVersion: string; reason: string } & (
  | { action: 'assign'; assigneeUserId: string | null }
  | { action: 'transition'; toState: FindingWorkflowTargetState }
  | { action: 'comment' }
  | { action: 'suppress'; kind: FindingWorkflowSuppressionKind; expiresAt: string | null }
  | { action: 'clear_suppression' }
);

export type FindingWorkflowSnapshot = {
  lifecycleState: FindingLifecycleState;
  assignment: { userId: string; membershipId: string; evidenceVersion: string } | null;
  suppression: {
    id: string;
    kind: FindingWorkflowSuppressionKind | null;
    evidenceVersion: string | null;
    status: 'active' | 'expired' | 'revoked';
    expiresAt: string | null;
  } | null;
};

export type FindingWorkflowEvent = {
  id: string;
  revision: number;
  evidenceVersion: string;
  scanId: string;
  sourceDigest: string | null;
  actorUserId: string;
  action: FindingWorkflowChange['action'];
  reason: string;
  previous: FindingWorkflowSnapshot;
  next: FindingWorkflowSnapshot;
  createdAt: string;
};

export type FindingWorkflowState = {
  workspaceId: string;
  repositoryId: string;
  findingId: string;
  version: string;
  evidenceVersion: string;
  scanId: string;
  revision: number;
  lifecycleState: FindingLifecycleState;
  assignment: {
    userId: string | null;
    status: 'unassigned' | 'active' | 'stale_evidence' | 'revoked';
  };
  suppression: (Omit<NonNullable<FindingWorkflowSnapshot['suppression']>, 'status'> & {
    status: NonNullable<FindingWorkflowSnapshot['suppression']>['status'] | 'stale_evidence';
    effective: boolean;
  }) | null;
};

export class FindingWorkflowError extends Error {
  constructor(public readonly code:
    | 'FINDING_NOT_FOUND'
    | 'FINDING_WORKFLOW_INVALID_INPUT'
    | 'FINDING_WORKFLOW_FORBIDDEN'
    | 'FINDING_WORKFLOW_ASSIGNEE_UNAVAILABLE'
    | 'FINDING_WORKFLOW_CONFLICT'
    | 'FINDING_WORKFLOW_SUPPRESSION_CONFLICT'
    | 'FINDING_WORKFLOW_TRANSITION_REJECTED'
    | 'FINDING_WORKFLOW_UNAVAILABLE') {
    super(code);
    this.name = 'FindingWorkflowError';
  }
}

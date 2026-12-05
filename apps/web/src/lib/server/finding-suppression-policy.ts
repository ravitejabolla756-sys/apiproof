import { workspaceRoleCan, type WorkspaceRole } from './workspace-policy.js';

export type FindingSuppressionActor = { userId: string; role: WorkspaceRole };

export type FindingSuppressionDecision = {
  allowed: boolean;
  code: 'ALLOWED' | 'WORKSPACE_MISMATCH' | 'ACTOR_NOT_AUTHORIZED' | 'REASON_REQUIRED' | 'EXPIRY_INVALID';
};

/**
 * Policy-only boundary for a future reversible suppression record. Suppression
 * must be persisted as an auditable event; this function performs no mutation.
 */
export function evaluateFindingSuppression(input: {
  findingWorkspaceId: string;
  requestedWorkspaceId: string;
  actor: FindingSuppressionActor;
  reason: string;
  expiresAt?: string | null;
  now?: Date;
}): FindingSuppressionDecision {
  if (input.findingWorkspaceId !== input.requestedWorkspaceId) return { allowed: false, code: 'WORKSPACE_MISMATCH' };
  if (!workspaceRoleCan(input.actor.role, 'finding:suppress')) return { allowed: false, code: 'ACTOR_NOT_AUTHORIZED' };
  if (input.reason.trim().length < 10) return { allowed: false, code: 'REASON_REQUIRED' };
  if (input.expiresAt) {
    const expiry = Date.parse(input.expiresAt);
    if (!Number.isFinite(expiry) || expiry <= (input.now ?? new Date()).getTime()) return { allowed: false, code: 'EXPIRY_INVALID' };
  }
  return { allowed: true, code: 'ALLOWED' };
}

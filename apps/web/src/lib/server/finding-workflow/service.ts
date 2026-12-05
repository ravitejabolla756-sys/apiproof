import { randomUUID } from 'node:crypto';
import { PostgresTenantContextError, withPostgresTenantContext } from '../db/postgres-tenant-context.js';
import type { DatabaseAdapter } from '../db/types.js';
import { transitionFindingInTransaction } from '../finding-lifecycle.js';
import { recordWorkspaceAuditEvent } from '../organization-service.js';
import { validateSafeId } from '../validation.js';
import { workspaceRoleCan } from '../workspace-policy.js';
import {
  FINDING_WORKFLOW_HISTORY_PAGE_SIZE,
  findRepositoryMembership,
  findWorkflowFinding,
  hashFields,
  insertWorkflowEvent,
  readWorkflowEvents,
} from './repository.js';
import type { WorkflowFinding } from './repository.js';
import { changeWorkflowSuppression, readWorkflowSuppression, suppressionWithinTransaction } from './suppression.js';
import { FindingWorkflowError } from './types.js';
import type {
  FindingWorkflowChange,
  FindingWorkflowEvent,
  FindingWorkflowIdentity,
  FindingWorkflowSnapshot,
  FindingWorkflowState,
} from './types.js';
import { parseFindingWorkflowChange } from './validation.js';

type WorkflowActor = Omit<FindingWorkflowIdentity, 'findingId'>;
type WorkflowMutation = { findingId: string; change: FindingWorkflowChange };
type LoadedWorkflow = { finding: WorkflowFinding; state: FindingWorkflowState; snapshot: FindingWorkflowSnapshot };

export const FINDING_WORKFLOW_BATCH_LIMIT = 20;

function requireActorIdentity(actor: WorkflowActor): void {
  if (![actor.workspaceId, actor.actorUserId, actor.sessionId].every((id) => validateSafeId(id).valid)) {
    throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
  }
}

async function withWorkflowAccess<T>(
  db: DatabaseAdapter,
  actor: WorkflowActor,
  write: boolean,
  operation: (tx: DatabaseAdapter) => Promise<T>,
): Promise<T> {
  requireActorIdentity(actor);
  // PostgreSQL enablement requires a reviewed migration and role policies.
  if (db.engine !== 'sqlite') throw new FindingWorkflowError('FINDING_WORKFLOW_UNAVAILABLE');
  try {
    return await withPostgresTenantContext(db, actor.actorUserId, actor.workspaceId, async (tx) => {
      const membership = await findRepositoryMembership(tx, actor.workspaceId, actor.actorUserId);
      if (!membership) throw new FindingWorkflowError('FINDING_NOT_FOUND');
      if (write && !workspaceRoleCan(membership.role, 'provider_rules:review')) {
        throw new FindingWorkflowError('FINDING_WORKFLOW_FORBIDDEN');
      }
      return operation(tx);
    }, actor.sessionId);
  } catch (error) {
    if (error instanceof PostgresTenantContextError) throw new FindingWorkflowError('FINDING_NOT_FOUND');
    if (write && error instanceof Error && 'errcode' in error && typeof error.errcode === 'number' && (error.errcode & 255) === 5) {
      throw new FindingWorkflowError('FINDING_WORKFLOW_CONFLICT');
    }
    throw error;
  }
}

async function projectWorkflow(
  tx: DatabaseAdapter,
  finding: WorkflowFinding,
  revision: number,
  snapshot: FindingWorkflowSnapshot,
): Promise<FindingWorkflowState> {
  let assignment: FindingWorkflowState['assignment'] = { userId: null, status: 'unassigned' };
  if (snapshot.assignment) {
    const stored = snapshot.assignment;
    if (stored.evidenceVersion !== finding.evidenceVersion) {
      assignment = { userId: null, status: 'stale_evidence' };
    } else {
      const membership = await findRepositoryMembership(tx, finding.workspaceId, stored.userId);
      assignment = membership?.id === stored.membershipId
        ? { userId: stored.userId, status: 'active' }
        : { userId: null, status: 'revoked' };
    }
  }

  let suppression: FindingWorkflowState['suppression'] = null;
  if (snapshot.suppression) {
    const stored = snapshot.suppression;
    const stale = stored.evidenceVersion !== null && stored.evidenceVersion !== finding.evidenceVersion;
    const status = stored.status === 'active' && stale ? 'stale_evidence' : stored.status;
    suppression = { ...stored, status, effective: status === 'active' };
  }

  return {
    workspaceId: finding.workspaceId, repositoryId: finding.repositoryId, findingId: finding.findingId,
    scanId: finding.scanId, evidenceVersion: finding.evidenceVersion, revision,
    version: hashFields([finding.evidenceVersion, revision, snapshot.lifecycleState, finding.status, assignment, suppression]),
    lifecycleState: snapshot.lifecycleState, assignment, suppression,
  };
}

async function loadWorkflow(tx: DatabaseAdapter, identity: FindingWorkflowIdentity): Promise<LoadedWorkflow> {
  const finding = await findWorkflowFinding(tx, identity);
  const [latest] = await readWorkflowEvents(tx, finding, 1);
  const snapshot: FindingWorkflowSnapshot = {
    lifecycleState: finding.lifecycleState,
    assignment: latest?.next.assignment ?? null,
    suppression: await readWorkflowSuppression(suppressionWithinTransaction(tx), identity, latest?.next.suppression ?? null),
  };
  return { finding, snapshot, state: await projectWorkflow(tx, finding, latest?.revision ?? 0, snapshot) };
}

export async function getFindingWorkflow(db: DatabaseAdapter, identity: FindingWorkflowIdentity, before?: number) {
  if (!validateSafeId(identity.findingId).valid || (before !== undefined && (!Number.isSafeInteger(before) || before < 1))) {
    throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
  }
  return withWorkflowAccess(db, identity, false, async (tx) => {
    const { finding, state } = await loadWorkflow(tx, identity);
    const events = await readWorkflowEvents(tx, finding, FINDING_WORKFLOW_HISTORY_PAGE_SIZE + 1, before);
    const history = events.slice(0, FINDING_WORKFLOW_HISTORY_PAGE_SIZE);
    return { state, history, nextBefore: events.length > history.length ? history.at(-1)!.revision : null };
  });
}

async function applyChange(
  tx: DatabaseAdapter,
  identity: FindingWorkflowIdentity,
  change: FindingWorkflowChange,
  current: LoadedWorkflow,
  id: string,
): Promise<FindingWorkflowSnapshot> {
  const next = { ...current.snapshot };
  switch (change.action) {
    case 'assign': {
      next.assignment = null;
      if (change.assigneeUserId !== null) {
        const membership = await findRepositoryMembership(tx, identity.workspaceId, change.assigneeUserId);
        if (!membership) throw new FindingWorkflowError('FINDING_WORKFLOW_ASSIGNEE_UNAVAILABLE');
        next.assignment = { userId: change.assigneeUserId, membershipId: membership.id, evidenceVersion: current.state.evidenceVersion };
      }
      break;
    }
    case 'transition': {
      try {
        const result = await transitionFindingInTransaction(tx, {
          workspaceId: identity.workspaceId, findingId: identity.findingId, actorUserId: identity.actorUserId,
          toState: change.toState, reason: change.reason, idempotencyKey: id,
          evidence: { scanId: current.finding.scanId, details: { evidenceVersion: current.state.evidenceVersion } },
        });
        next.lifecycleState = result.state;
      } catch (error) {
        if (error instanceof Error && error.message.startsWith('FINDING_LIFECYCLE_TRANSITION_REJECTED:')) {
          throw new FindingWorkflowError('FINDING_WORKFLOW_TRANSITION_REJECTED');
        }
        if (error instanceof Error && error.message === 'FINDING_LIFECYCLE_CONFLICT') {
          throw new FindingWorkflowError('FINDING_WORKFLOW_CONFLICT');
        }
        throw error;
      }
      break;
    }
    case 'suppress':
    case 'clear_suppression':
      next.suppression = await changeWorkflowSuppression(
        suppressionWithinTransaction(tx), identity, change, id, current.state.evidenceVersion, next.suppression,
      );
      break;
    case 'comment':
      break;
  }
  return next;
}

async function applyWorkflowMutation(tx: DatabaseAdapter, actor: WorkflowActor, mutation: WorkflowMutation) {
  const identity = { ...actor, findingId: mutation.findingId };
  const current = await loadWorkflow(tx, identity);
  const { change } = mutation;
  if (change.expectedVersion !== current.state.version) throw new FindingWorkflowError('FINDING_WORKFLOW_CONFLICT');
  const id = `fwe_${randomUUID()}`;
  const next = await applyChange(tx, identity, change, current, id);
  const event: FindingWorkflowEvent = {
    id, revision: current.state.revision + 1, evidenceVersion: current.state.evidenceVersion,
    scanId: current.finding.scanId, sourceDigest: current.finding.sourceDigest, actorUserId: actor.actorUserId,
    action: change.action, reason: change.reason, previous: current.snapshot, next, createdAt: new Date().toISOString(),
  };
  await insertWorkflowEvent(tx, current.finding, event);
  await recordWorkspaceAuditEvent(tx, actor.workspaceId, actor.actorUserId, `finding_workflow.${change.action}`, 'finding', mutation.findingId, {
    repositoryId: current.finding.repositoryId, revision: event.revision, workflowEventId: event.id, evidenceVersion: event.evidenceVersion,
  });
  // The lifecycle service can change the legacy status alongside the state.
  const finding = change.action === 'transition' ? await findWorkflowFinding(tx, identity) : current.finding;
  const state = await projectWorkflow(tx, finding, event.revision, next);
  return { state, event };
}

/** Runs an all-or-nothing batch in one authorized workspace. Each finding needs
 * its own optimistic version. A conflict rolls back every change and audit. */
export async function updateFindingWorkflows(db: DatabaseAdapter, actor: WorkflowActor, mutations: readonly WorkflowMutation[]) {
  if (mutations.length < 1 || mutations.length > FINDING_WORKFLOW_BATCH_LIMIT
      || mutations.some(({ findingId }) => !validateSafeId(findingId).valid)
      || new Set(mutations.map(({ findingId }) => findingId)).size !== mutations.length) {
    throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
  }
  const validated = mutations.map(({ findingId, change }) => ({ findingId, change: parseFindingWorkflowChange(change) }));
  return withWorkflowAccess(db, actor, true, async (tx) => {
    const results = [];
    for (const mutation of validated) results.push(await applyWorkflowMutation(tx, actor, mutation));
    return results;
  });
}

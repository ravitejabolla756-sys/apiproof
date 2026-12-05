import type { DatabaseAdapter } from '../db/types.js';
import {
  getFindingTriageState,
  suppressFinding,
  unsuppressFinding,
} from '../finding-risk-suppression.js';
import type { FindingSuppression } from '../finding-risk-suppression.js';
import { FindingWorkflowError } from './types.js';
import type { FindingWorkflowChange, FindingWorkflowIdentity, FindingWorkflowSnapshot } from './types.js';

type Suppression = NonNullable<FindingWorkflowSnapshot['suppression']>;
type SuppressionChange = Extract<FindingWorkflowChange, { action: 'suppress' | 'clear_suppression' }>;

/** SQLite's adapter queues transactions. Join the outer tenant transaction so
 * the existing suppression service and the workflow event commit together. */
export function suppressionWithinTransaction(tx: DatabaseAdapter): DatabaseAdapter {
  const scope: DatabaseAdapter = {
    engine: tx.engine,
    query: tx.query.bind(tx),
    queryOne: tx.queryOne.bind(tx),
    execute: tx.execute.bind(tx),
    transaction: (run) => run(scope),
    close: async () => { throw new Error('FINDING_WORKFLOW_TRANSACTION_OWNED_BY_CALLER'); },
  };
  return scope;
}

function describeSuppression(
  suppression: FindingSuppression,
  status: Suppression['status'],
  annotation: Pick<Suppression, 'kind' | 'evidenceVersion'> | null,
): Suppression {
  return {
    id: suppression.id, status, expiresAt: suppression.expiresAt,
    kind: annotation?.kind ?? null, evidenceVersion: annotation?.evidenceVersion ?? null,
  };
}

export async function readWorkflowSuppression(
  tx: DatabaseAdapter,
  identity: FindingWorkflowIdentity,
  previous: Suppression | null,
): Promise<Suppression | null> {
  const triage = await getFindingTriageState(tx, identity);
  if (!triage.suppression || !triage.status) return null;
  const annotation = previous?.id === triage.suppression.id ? previous : null;
  return describeSuppression(triage.suppression, triage.status, annotation);
}

export async function changeWorkflowSuppression(
  tx: DatabaseAdapter,
  identity: FindingWorkflowIdentity,
  change: SuppressionChange,
  eventId: string,
  evidenceVersion: string,
  current: Suppression | null,
): Promise<Suppression> {
  if (change.action === 'clear_suppression') {
    if (!current || current.status === 'revoked') throw new FindingWorkflowError('FINDING_WORKFLOW_SUPPRESSION_CONFLICT');
    const revoked = await unsuppressFinding(tx, { ...identity, reason: change.reason, idempotencyKey: eventId });
    return describeSuppression(revoked, 'revoked', current);
  }

  if (change.expiresAt && Date.parse(change.expiresAt) <= Date.now()) {
    throw new FindingWorkflowError('FINDING_WORKFLOW_INVALID_INPUT');
  }
  const stale = Boolean(current?.evidenceVersion && current.evidenceVersion !== evidenceVersion);
  if (current?.status === 'active' && !stale) throw new FindingWorkflowError('FINDING_WORKFLOW_SUPPRESSION_CONFLICT');
  if (current && current.status !== 'revoked') {
    await unsuppressFinding(tx, {
      ...identity,
      reason: 'Replacing a stale or expired finding suppression.',
      idempotencyKey: `${eventId}:replacement`,
    });
  }

  const suppression = await suppressFinding(tx, {
    ...identity,
    reason: change.reason,
    expiresAt: change.expiresAt,
    idempotencyKey: eventId,
  });
  return describeSuppression(suppression, 'active', { kind: change.kind, evidenceVersion });
}

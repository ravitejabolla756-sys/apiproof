import { createHash } from 'node:crypto';
import type { DatabaseAdapter } from '../db/types.js';
import type { FindingLifecycleState } from '../finding-lifecycle.js';
import { workspaceRoleCan } from '../workspace-policy.js';
import { FindingWorkflowError } from './types.js';
import type { FindingWorkflowEvent, FindingWorkflowIdentity, FindingWorkflowSnapshot } from './types.js';

type FindingRow = {
  id: string;
  repository_id: string;
  scan_id: string;
  sha: string;
  source_digest: string | null;
  evidence: string;
  reason_codes: string;
  reason: string;
  confidence: number;
  line_number: number;
  status: string;
  lifecycle_state: FindingLifecycleState;
};

type FindingScope = Pick<FindingWorkflowIdentity, 'workspaceId' | 'findingId'> & { repositoryId: string };

export type WorkflowFinding = FindingScope & {
  scanId: string;
  sourceDigest: string | null;
  evidenceVersion: string;
  lifecycleState: FindingLifecycleState;
  status: string;
};

type EventRow = {
  id: string;
  revision: number;
  evidence_version: string;
  scan_id: string;
  source_digest: string | null;
  actor_user_id: string;
  action: FindingWorkflowEvent['action'];
  reason: string;
  previous_json: string;
  next_json: string;
  created_at: string;
};

export const FINDING_WORKFLOW_HISTORY_PAGE_SIZE = 25;

export function hashFields(fields: readonly unknown[]): string {
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex');
}

export async function findWorkflowFinding(tx: DatabaseAdapter, input: Pick<FindingWorkflowIdentity, 'workspaceId' | 'findingId'>): Promise<WorkflowFinding> {
  const row = await tx.queryOne<FindingRow>(`
    SELECT f.id, f.repository_id, f.scan_id, s.sha, f.source_digest, f.evidence, f.reason_codes, f.reason,
           f.confidence, f.line_number, f.status, COALESCE(f.lifecycle_state, 'open') AS lifecycle_state
    FROM findings f
    JOIN repositories r ON r.id = f.repository_id
    JOIN scans s ON s.id = f.scan_id AND s.repository_id = r.id
    WHERE f.id = ? AND r.workspace_id = ? AND r.lifecycle = 'active'
  `, [input.findingId, input.workspaceId]);
  if (!row) throw new FindingWorkflowError('FINDING_NOT_FOUND');
  return {
    workspaceId: input.workspaceId,
    repositoryId: row.repository_id,
    findingId: row.id,
    scanId: row.scan_id,
    sourceDigest: row.source_digest,
    evidenceVersion: hashFields([
      input.workspaceId, row.repository_id, row.id, row.scan_id, row.sha, row.source_digest,
      row.evidence, row.reason_codes, row.reason, row.confidence, row.line_number,
    ]),
    lifecycleState: row.lifecycle_state,
    status: row.status,
  };
}

export async function findRepositoryMembership(tx: DatabaseAdapter, workspaceId: string, userId: string) {
  // Repository authorization currently grants read access to members of its workspace.
  const membership = await tx.queryOne<{ id: string; role: string }>(
    'SELECT id, role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, userId],
  );
  return membership && workspaceRoleCan(membership.role, 'repository:read') ? membership : null;
}

function mapEvent(row: EventRow): FindingWorkflowEvent {
  return {
    id: row.id, revision: row.revision, evidenceVersion: row.evidence_version,
    scanId: row.scan_id, sourceDigest: row.source_digest, actorUserId: row.actor_user_id,
    action: row.action, reason: row.reason, createdAt: row.created_at,
    previous: JSON.parse(row.previous_json) as FindingWorkflowSnapshot,
    next: JSON.parse(row.next_json) as FindingWorkflowSnapshot,
  };
}

export async function readWorkflowEvents(tx: DatabaseAdapter, finding: FindingScope, limit: number, before?: number): Promise<FindingWorkflowEvent[]> {
  const params: unknown[] = [finding.workspaceId, finding.repositoryId, finding.findingId];
  if (before !== undefined) params.push(before);
  const rows = await tx.query<EventRow>(`
    SELECT id, revision, evidence_version, scan_id, source_digest, actor_user_id, action,
           reason, previous_json, next_json, created_at
    FROM finding_workflow_events
    WHERE workspace_id = ? AND repository_id = ? AND finding_id = ?
      ${before === undefined ? '' : 'AND revision < ?'}
    ORDER BY revision DESC LIMIT ?
  `, [...params, limit]);
  return rows.map(mapEvent);
}

export async function insertWorkflowEvent(tx: DatabaseAdapter, finding: FindingScope, event: FindingWorkflowEvent): Promise<void> {
  const inserted = await tx.execute(`
    INSERT INTO finding_workflow_events (
      id, workspace_id, repository_id, finding_id, revision, evidence_version, scan_id, source_digest,
      actor_user_id, action, reason, previous_json, next_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (workspace_id, repository_id, finding_id, revision) DO NOTHING
  `, [
    event.id, finding.workspaceId, finding.repositoryId, finding.findingId, event.revision,
    event.evidenceVersion, event.scanId, event.sourceDigest, event.actorUserId, event.action, event.reason,
    JSON.stringify(event.previous), JSON.stringify(event.next), event.createdAt,
  ]);
  if (inserted.changes !== 1) throw new FindingWorkflowError('FINDING_WORKFLOW_CONFLICT');
}

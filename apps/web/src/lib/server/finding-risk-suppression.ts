import crypto from 'node:crypto';
import { withPostgresTenantContext } from './db/postgres-tenant-context.js';
import { getDatabase, type DatabaseAdapter } from './db/index.js';
import { assertWorkspaceCapability, normalizeWorkspaceRole, type WorkspaceRole } from './workspace-policy.js';
import { calculateProviderRiskScore, type ProviderRiskScoreInput } from './provider-risk-score.js';
import { evaluateFindingSuppression } from './finding-suppression-policy.js';

type FindingRow = {
  id: string;
  repository_id: string;
  workspace_id: string;
  scan_id: string | null;
  status: string;
  source_digest: string | null;
};

export type FindingRiskAssessment = {
  id: string;
  workspaceId: string;
  repositoryId: string;
  findingId: string;
  scanId: string | null;
  policyVersion: string;
  score: number;
  band: 'low' | 'medium' | 'high' | 'critical';
  factors: string[];
  sourceDigest: string | null;
  idempotencyKey: string;
  createdAt: string;
};

export type FindingSuppression = {
  id: string;
  workspaceId: string;
  repositoryId: string;
  findingId: string;
  reason: string;
  createdBy: string;
  createdAt: string;
  expiresAt: string | null;
  revokedBy: string | null;
  revokedAt: string | null;
  status: 'active' | 'revoked';
  idempotencyKey: string;
};

export type FindingTriageState = {
  suppressed: boolean;
  status: 'active' | 'expired' | 'revoked' | null;
  suppression: FindingSuppression | null;
};

export type RecordFindingRiskAssessmentInput = {
  workspaceId: string;
  actorUserId: string;
  sessionId: string;
  findingId: string;
  policyVersion: string;
  scoreInput: ProviderRiskScoreInput;
  idempotencyKey: string;
  sourceDigest?: string | null;
};

export type SuppressFindingInput = {
  workspaceId: string;
  actorUserId: string;
  sessionId: string;
  findingId: string;
  reason: string;
  expiresAt?: string | null;
  idempotencyKey: string;
};

export type UnsuppressFindingInput = {
  workspaceId: string;
  actorUserId: string;
  sessionId: string;
  findingId: string;
  reason: string;
  idempotencyKey: string;
};

function id(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
}

function requireIdentity(input: { workspaceId: string; actorUserId: string; sessionId: string; findingId: string }): void {
  if (![input.workspaceId, input.actorUserId, input.sessionId, input.findingId].every((value) => value.trim())) {
    throw new Error('FINDING_TRIAGE_INPUT_INVALID');
  }
}

function requireInput(input: { workspaceId: string; actorUserId: string; sessionId: string; findingId: string; idempotencyKey: string }): void {
  requireIdentity(input);
  if (!input.idempotencyKey.trim()) throw new Error('FINDING_TRIAGE_INPUT_INVALID');
}

async function getFinding(tx: DatabaseAdapter, findingId: string): Promise<FindingRow | undefined> {
  return tx.queryOne<FindingRow>(`
    SELECT f.id, f.repository_id, r.workspace_id, f.scan_id, f.status, f.source_digest
    FROM findings f
    JOIN repositories r ON r.id = f.repository_id
    WHERE f.id = ?
  `, [findingId]);
}

function assertFindingWorkspace(finding: FindingRow | undefined, workspaceId: string): FindingRow {
  if (!finding) throw new Error('FINDING_NOT_FOUND');
  if (finding.workspace_id !== workspaceId) throw new Error('FINDING_WORKSPACE_MISMATCH');
  return finding;
}

async function requireTriageRole(tx: DatabaseAdapter, userId: string, workspaceId: string): Promise<WorkspaceRole> {
  const membership = await tx.queryOne<{ role: string }>(
    'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?',
    [workspaceId, userId],
  );
  if (!membership) throw new Error('TENANT_MEMBERSHIP_REQUIRED');
  const role = normalizeWorkspaceRole(membership.role);
  assertWorkspaceCapability(role, 'provider_rules:review');
  return role;
}

function mapRisk(row: {
  id: string;
  workspace_id: string;
  repository_id: string;
  finding_id: string;
  scan_id: string | null;
  policy_version: string;
  score: number;
  band: 'low' | 'medium' | 'high' | 'critical';
  factors_json: string;
  source_digest: string | null;
  idempotency_key: string;
  created_at: string;
}): FindingRiskAssessment {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    repositoryId: row.repository_id,
    findingId: row.finding_id,
    scanId: row.scan_id,
    policyVersion: row.policy_version,
    score: Number(row.score),
    band: row.band,
    factors: JSON.parse(row.factors_json) as string[],
    sourceDigest: row.source_digest,
    idempotencyKey: row.idempotency_key,
    createdAt: row.created_at,
  };
}

function mapSuppression(row: {
  id: string;
  workspace_id: string;
  repository_id: string;
  finding_id: string;
  reason: string;
  created_by: string;
  created_at: string;
  expires_at: string | null;
  revoked_by: string | null;
  revoked_at: string | null;
  status: 'active' | 'revoked';
  idempotency_key: string;
}): FindingSuppression {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    repositoryId: row.repository_id,
    findingId: row.finding_id,
    reason: row.reason,
    createdBy: row.created_by,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
    revokedBy: row.revoked_by,
    revokedAt: row.revoked_at,
    status: row.status,
    idempotencyKey: row.idempotency_key,
  };
}

async function recordRiskInTransaction(tx: DatabaseAdapter, input: RecordFindingRiskAssessmentInput): Promise<FindingRiskAssessment> {
  const role = await requireTriageRole(tx, input.actorUserId, input.workspaceId);
  assertWorkspaceCapability(role, 'provider_rules:review');
  const finding = assertFindingWorkspace(await getFinding(tx, input.findingId), input.workspaceId);
  const score = calculateProviderRiskScore(input.scoreInput);
  const sourceDigest = input.sourceDigest ?? finding.source_digest;
  const factorsJson = JSON.stringify(score.factors);
  const existing = await tx.queryOne<Parameters<typeof mapRisk>[0]>(
    'SELECT id, workspace_id, repository_id, finding_id, scan_id, policy_version, score, band, factors_json, source_digest, idempotency_key, created_at FROM finding_risk_assessments WHERE workspace_id = ? AND idempotency_key = ?',
    [input.workspaceId, input.idempotencyKey],
  );
  if (existing) {
    if (existing.finding_id !== input.findingId || existing.policy_version !== input.policyVersion || existing.score !== score.score || existing.band !== score.band || existing.factors_json !== factorsJson || existing.source_digest !== sourceDigest) {
      throw new Error('FINDING_RISK_IDEMPOTENCY_CONFLICT');
    }
    return mapRisk(existing);
  }

  const createdAt = new Date().toISOString();
  await tx.execute(`
    INSERT INTO finding_risk_assessments
      (id, workspace_id, repository_id, finding_id, scan_id, policy_version, score, band, factors_json, source_digest, idempotency_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
  `, [
    id('fra'), input.workspaceId, finding.repository_id, input.findingId, finding.scan_id,
    input.policyVersion, score.score, score.band, factorsJson,
    sourceDigest, input.idempotencyKey, createdAt,
  ]);
  const persisted = await tx.queryOne<Parameters<typeof mapRisk>[0]>(
    'SELECT id, workspace_id, repository_id, finding_id, scan_id, policy_version, score, band, factors_json, source_digest, idempotency_key, created_at FROM finding_risk_assessments WHERE workspace_id = ? AND idempotency_key = ?',
    [input.workspaceId, input.idempotencyKey],
  );
  if (!persisted) throw new Error('FINDING_RISK_PERSISTENCE_FAILED');
  return mapRisk(persisted);
}

export async function recordFindingRiskAssessment(db: DatabaseAdapter, input: RecordFindingRiskAssessmentInput): Promise<FindingRiskAssessment> {
  requireInput(input);
  if (!input.policyVersion.trim()) throw new Error('FINDING_RISK_POLICY_VERSION_REQUIRED');
  return withPostgresTenantContext(db, input.actorUserId, input.workspaceId, (tx) => recordRiskInTransaction(tx, input), input.sessionId);
}

async function getSuppressionByIdempotency(tx: DatabaseAdapter, workspaceId: string, key: string): Promise<FindingSuppression | null> {
  const row = await tx.queryOne<Parameters<typeof mapSuppression>[0]>(
    'SELECT id, workspace_id, repository_id, finding_id, reason, created_by, created_at, expires_at, revoked_by, revoked_at, status, idempotency_key FROM finding_suppressions WHERE workspace_id = ? AND idempotency_key = ?',
    [workspaceId, key],
  );
  return row ? mapSuppression(row) : null;
}

async function writeTriageEvent(tx: DatabaseAdapter, input: {
  workspaceId: string;
  repositoryId: string;
  findingId: string;
  suppressionId: string;
  actorUserId: string;
  eventType: 'suppressed' | 'unsuppressed';
  findingStatus: string;
  reason: string;
  idempotencyKey: string;
  createdAt: string;
}): Promise<void> {
  await tx.execute(`
    INSERT INTO finding_triage_events
      (id, workspace_id, repository_id, finding_id, suppression_id, actor_user_id, event_type, finding_status, reason, evidence_json, idempotency_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
  `, [
    id('fte'), input.workspaceId, input.repositoryId, input.findingId, input.suppressionId,
    input.actorUserId, input.eventType, input.findingStatus, input.reason,
    JSON.stringify({ source: 'finding-triage', eventType: input.eventType }), input.idempotencyKey, input.createdAt,
  ]);
}

export async function suppressFinding(db: DatabaseAdapter, input: SuppressFindingInput): Promise<FindingSuppression> {
  requireInput(input);
  return withPostgresTenantContext(db, input.actorUserId, input.workspaceId, async (tx) => {
    const role = await requireTriageRole(tx, input.actorUserId, input.workspaceId);
    const finding = assertFindingWorkspace(await getFinding(tx, input.findingId), input.workspaceId);
    const decision = evaluateFindingSuppression({
      findingWorkspaceId: finding.workspace_id,
      requestedWorkspaceId: input.workspaceId,
      actor: { userId: input.actorUserId, role },
      reason: input.reason,
      ...(input.expiresAt !== undefined ? { expiresAt: input.expiresAt } : {}),
    });
    if (!decision.allowed) throw new Error(`FINDING_SUPPRESSION_${decision.code}`);

    const existing = await getSuppressionByIdempotency(tx, input.workspaceId, input.idempotencyKey);
    if (existing) {
      if (existing.findingId !== input.findingId || existing.reason !== input.reason.trim()) throw new Error('FINDING_SUPPRESSION_IDEMPOTENCY_CONFLICT');
      return existing;
    }
    const active = await tx.queryOne<{ id: string }>(
      "SELECT id FROM finding_suppressions WHERE workspace_id = ? AND finding_id = ? AND status = 'active'",
      [input.workspaceId, input.findingId],
    );
    if (active) throw new Error('FINDING_ALREADY_SUPPRESSED');

    const createdAt = new Date().toISOString();
    const inserted = await tx.execute(`
      INSERT INTO finding_suppressions
        (id, workspace_id, repository_id, finding_id, reason, created_by, created_at, expires_at, revoked_by, revoked_at, status, idempotency_key)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, 'active', ?)
      ON CONFLICT (workspace_id, idempotency_key) DO NOTHING
    `, [id('fsu'), input.workspaceId, finding.repository_id, input.findingId, input.reason.trim(), input.actorUserId, createdAt, input.expiresAt ?? null, input.idempotencyKey]);
    if (inserted.changes !== 1) {
      const activeAfterRace = await tx.queryOne<{ id: string }>(
        "SELECT id FROM finding_suppressions WHERE workspace_id = ? AND finding_id = ? AND status = 'active'",
        [input.workspaceId, input.findingId],
      );
      if (activeAfterRace) throw new Error('FINDING_ALREADY_SUPPRESSED');
      throw new Error('FINDING_SUPPRESSION_PERSISTENCE_FAILED');
    }
    const suppression = await getSuppressionByIdempotency(tx, input.workspaceId, input.idempotencyKey);
    if (!suppression) throw new Error('FINDING_SUPPRESSION_PERSISTENCE_FAILED');
    await writeTriageEvent(tx, {
      workspaceId: input.workspaceId, repositoryId: finding.repository_id, findingId: input.findingId,
      suppressionId: suppression.id, actorUserId: input.actorUserId, eventType: 'suppressed', findingStatus: finding.status,
      reason: input.reason.trim(), idempotencyKey: input.idempotencyKey, createdAt,
    });
    return suppression;
  }, input.sessionId);
}

export async function unsuppressFinding(db: DatabaseAdapter, input: UnsuppressFindingInput): Promise<FindingSuppression> {
  requireInput(input);
  if (input.reason.trim().length < 10) throw new Error('FINDING_SUPPRESSION_REASON_REQUIRED');
  return withPostgresTenantContext(db, input.actorUserId, input.workspaceId, async (tx) => {
    await requireTriageRole(tx, input.actorUserId, input.workspaceId);
    const finding = assertFindingWorkspace(await getFinding(tx, input.findingId), input.workspaceId);
    const priorEvent = await tx.queryOne<{ suppression_id: string; finding_id: string; event_type: string }>(
      'SELECT suppression_id, finding_id, event_type FROM finding_triage_events WHERE workspace_id = ? AND idempotency_key = ?',
      [input.workspaceId, input.idempotencyKey],
    );
    if (priorEvent) {
      if (priorEvent.finding_id !== input.findingId || priorEvent.event_type !== 'unsuppressed') throw new Error('FINDING_SUPPRESSION_IDEMPOTENCY_CONFLICT');
      const prior = await tx.queryOne<Parameters<typeof mapSuppression>[0]>(
        'SELECT id, workspace_id, repository_id, finding_id, reason, created_by, created_at, expires_at, revoked_by, revoked_at, status, idempotency_key FROM finding_suppressions WHERE id = ?',
        [priorEvent.suppression_id],
      );
      if (!prior) throw new Error('FINDING_SUPPRESSION_PERSISTENCE_FAILED');
      return mapSuppression(prior);
    }
    const active = await tx.queryOne<Parameters<typeof mapSuppression>[0]>(
      "SELECT id, workspace_id, repository_id, finding_id, reason, created_by, created_at, expires_at, revoked_by, revoked_at, status, idempotency_key FROM finding_suppressions WHERE workspace_id = ? AND finding_id = ? AND status = 'active'",
      [input.workspaceId, input.findingId],
    );
    if (!active) throw new Error('FINDING_NOT_SUPPRESSED');
    const now = new Date().toISOString();
    const updated = await tx.execute(
      "UPDATE finding_suppressions SET status = 'revoked', revoked_by = ?, revoked_at = ? WHERE id = ? AND status = 'active'",
      [input.actorUserId, now, active.id],
    );
    if (updated.changes !== 1) throw new Error('FINDING_SUPPRESSION_CONFLICT');
    await writeTriageEvent(tx, {
      workspaceId: input.workspaceId, repositoryId: finding.repository_id, findingId: input.findingId,
      suppressionId: active.id, actorUserId: input.actorUserId, eventType: 'unsuppressed', findingStatus: finding.status,
      reason: input.reason.trim(), idempotencyKey: input.idempotencyKey, createdAt: now,
    });
    const revoked = await tx.queryOne<Parameters<typeof mapSuppression>[0]>(
      'SELECT id, workspace_id, repository_id, finding_id, reason, created_by, created_at, expires_at, revoked_by, revoked_at, status, idempotency_key FROM finding_suppressions WHERE id = ?',
      [active.id],
    );
    if (!revoked) throw new Error('FINDING_SUPPRESSION_PERSISTENCE_FAILED');
    return mapSuppression(revoked);
  }, input.sessionId);
}

export async function getFindingTriageState(db: DatabaseAdapter, input: { workspaceId: string; findingId: string; actorUserId: string; sessionId: string }): Promise<FindingTriageState> {
  requireIdentity(input);
  return withPostgresTenantContext(db, input.actorUserId, input.workspaceId, async (tx) => {
    assertFindingWorkspace(await getFinding(tx, input.findingId), input.workspaceId);
    const row = await tx.queryOne<Parameters<typeof mapSuppression>[0]>(
      "SELECT id, workspace_id, repository_id, finding_id, reason, created_by, created_at, expires_at, revoked_by, revoked_at, status, idempotency_key FROM finding_suppressions WHERE workspace_id = ? AND finding_id = ? ORDER BY created_at DESC LIMIT 1",
      [input.workspaceId, input.findingId],
    );
    if (!row) return { suppressed: false, status: null, suppression: null };
    const suppression = mapSuppression(row);
    if (suppression.status === 'revoked') return { suppressed: false, status: 'revoked', suppression };
    if (suppression.expiresAt && Date.parse(suppression.expiresAt) <= Date.now()) return { suppressed: false, status: 'expired', suppression };
    return { suppressed: true, status: 'active', suppression };
  }, input.sessionId);
}

export async function recordFindingRiskAssessmentForCurrentDatabase(input: RecordFindingRiskAssessmentInput): Promise<FindingRiskAssessment> {
  return recordFindingRiskAssessment(getDatabase(), input);
}

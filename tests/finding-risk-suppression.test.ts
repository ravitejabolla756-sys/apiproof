import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { createSession, createUser } from '../apps/web/src/lib/server/auth.js';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { runMigrations } from '../apps/web/src/lib/server/db/migrator.js';
import {
  getFindingTriageState,
  recordFindingRiskAssessment,
  suppressFinding,
  unsuppressFinding,
} from '../apps/web/src/lib/server/finding-risk-suppression.js';

const DB_PATH = path.resolve('.tmp/finding-risk-suppression.db');

async function workspaceFor(userId: string): Promise<string> {
  const row = await getDatabase().queryOne<{ workspace_id: string }>('SELECT workspace_id FROM workspace_members WHERE user_id = ?', [userId]);
  if (!row) throw new Error('fixture workspace missing');
  return row.workspace_id;
}

async function addFinding(workspaceId: string, userId: string, suffix: string): Promise<{ repositoryId: string; findingId: string }> {
  const db = getDatabase();
  const repositoryId = `repo_${suffix}`;
  const scanId = `scan_${suffix}`;
  const findingId = `finding_${suffix}`;
  const now = new Date().toISOString();
  await db.execute(`
    INSERT INTO repositories (id, workspace_id, user_id, owner, name, full_name, github_repository_id, default_branch, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'main', 'connected', ?)
  `, [repositoryId, workspaceId, userId, 'synthetic-owner', `repo-${suffix}`, `synthetic-owner/repo-${suffix}`, `github-${suffix}`, now]);
  await db.execute(`
    INSERT INTO scans (id, repository_id, sha, status, provider, started_at)
    VALUES (?, ?, ?, 'completed', 'openai', ?)
  `, [scanId, repositoryId, `sha-${suffix}`, now]);
  await db.execute(`
    INSERT INTO findings (
      id, scan_id, repository_id, usage_id, change_id, provider, title, description,
      severity, confidence, file_path, line_number, symbol, status, reason, reason_codes, evidence, source_digest, created_at
    ) VALUES (?, ?, ?, ?, ?, 'openai', 'Breaking change', 'Synthetic finding', 'high', 0.9, 'src/index.ts', 4, 'client.call', 'open', 'deprecated', '[]', '[]', ?, ?)
  `, [findingId, scanId, repositoryId, `usage-${suffix}`, `change-${suffix}`, `digest-${suffix}`, now]);
  return { repositoryId, findingId };
}

describe('persistent finding risk and suppression storage', () => {
  let ownerId: string;
  let memberId: string;
  let workspaceId: string;
  let findingId: string;
  let otherWorkspaceId: string;
  let otherFindingId: string;
  let ownerSessionId: string;
  let memberSessionId: string;

  beforeEach(async () => {
    process.env.NODE_ENV = 'test';
    process.env.APIPROOF_SKIP_DEFAULT_SEED = 'true';
    process.env.APIPROOF_DB_PATH = DB_PATH;
    if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
    initDatabase(DB_PATH);
    await runMigrations(getDatabase());

    const owner = createUser('triage-owner@example.test', 'Pass12345!', 'Triage Owner');
    const member = createUser('triage-member@example.test', 'Pass12345!', 'Triage Member');
    const other = createUser('triage-other@example.test', 'Pass12345!', 'Other Owner');
    ownerId = owner.id;
    memberId = member.id;
    ownerSessionId = createSession(owner.id).id;
    memberSessionId = createSession(member.id).id;
    workspaceId = await workspaceFor(owner.id);
    otherWorkspaceId = await workspaceFor(other.id);
    await getDatabase().execute(
      'INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?, ?)',
      ['wsm_triage_member', workspaceId, member.id, 'member', new Date().toISOString()],
    );
    ({ findingId } = await addFinding(workspaceId, owner.id, 'a'));
    ({ findingId: otherFindingId } = await addFinding(otherWorkspaceId, other.id, 'b'));
  });

  afterEach(async () => {
    await closeDatabase();
    if (fs.existsSync(DB_PATH)) fs.unlinkSync(DB_PATH);
    delete process.env.APIPROOF_DB_PATH;
    delete process.env.APIPROOF_SKIP_DEFAULT_SEED;
  });

  it('applies migration 028 and records immutable, idempotent risk assessments', async () => {
    const input = {
      workspaceId,
      actorUserId: ownerId,
      sessionId: ownerSessionId,
      findingId,
      policyVersion: 'provider-risk-v1',
      scoreInput: { severity: 'high' as const, confidence: 0.9, evidenceCoverage: 'complete' as const, staticEvidence: true },
      idempotencyKey: 'risk:finding-a:v1',
    };
    const first = await recordFindingRiskAssessment(getDatabase(), input);
    const replay = await recordFindingRiskAssessment(getDatabase(), input);
    expect(first).toMatchObject({ findingId, workspaceId, score: 66, band: 'high', policyVersion: 'provider-risk-v1' });
    expect(replay.id).toBe(first.id);
    await expect(recordFindingRiskAssessment(getDatabase(), {
      ...input,
      scoreInput: { ...input.scoreInput, severity: 'critical' },
    })).rejects.toThrow('FINDING_RISK_IDEMPOTENCY_CONFLICT');
    expect(await getDatabase().queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM finding_risk_assessments WHERE finding_id = ?', [findingId])).toEqual({ count: 1 });
  });

  it('enforces tenant and capability boundaries for suppression, then records reversible audit events', async () => {
    await expect(suppressFinding(getDatabase(), {
      workspaceId,
      actorUserId: memberId,
      sessionId: memberSessionId,
      findingId,
      reason: 'Member must not suppress findings',
      idempotencyKey: 'suppress:member-denied',
    })).rejects.toThrow('WORKSPACE_CAPABILITY_DENIED');
    await expect(recordFindingRiskAssessment(getDatabase(), {
      workspaceId,
      actorUserId: memberId,
      sessionId: memberSessionId,
      findingId,
      policyVersion: 'provider-risk-v1',
      scoreInput: { severity: 'high', confidence: 0.9, evidenceCoverage: 'complete', staticEvidence: true },
      idempotencyKey: 'risk:member-denied',
    })).rejects.toThrow('WORKSPACE_CAPABILITY_DENIED');
    await expect(suppressFinding(getDatabase(), {
      workspaceId,
      actorUserId: ownerId,
      sessionId: ownerSessionId,
      findingId: otherFindingId,
      reason: 'Cross tenant suppression must be denied',
      idempotencyKey: 'suppress:cross-tenant',
    })).rejects.toThrow('FINDING_WORKSPACE_MISMATCH');

    const suppression = await suppressFinding(getDatabase(), {
      workspaceId,
      actorUserId: ownerId,
      sessionId: ownerSessionId,
      findingId,
      reason: 'Reviewed against the current provider evidence',
      idempotencyKey: 'suppress:finding-a:v1',
    });
    expect(suppression).toMatchObject({ findingId, workspaceId, status: 'active' });
    expect(await suppressFinding(getDatabase(), {
      workspaceId,
      actorUserId: ownerId,
      sessionId: ownerSessionId,
      findingId,
      reason: 'Reviewed against the current provider evidence',
      idempotencyKey: 'suppress:finding-a:v1',
    })).toMatchObject({ id: suppression.id });
    await expect(suppressFinding(getDatabase(), {
      workspaceId,
      actorUserId: ownerId,
      sessionId: ownerSessionId,
      findingId,
      reason: 'A second active suppression must be rejected',
      idempotencyKey: 'suppress:finding-a:v2',
    })).rejects.toThrow('FINDING_ALREADY_SUPPRESSED');

    expect(await getFindingTriageState(getDatabase(), { workspaceId, findingId, actorUserId: ownerId, sessionId: ownerSessionId })).toMatchObject({ suppressed: true, status: 'active' });
    const revoked = await unsuppressFinding(getDatabase(), {
      workspaceId,
      actorUserId: ownerId,
      sessionId: ownerSessionId,
      findingId,
      reason: 'Review completed and suppression is no longer needed',
      idempotencyKey: 'unsuppress:finding-a:v1',
    });
    expect(revoked.status).toBe('revoked');
    expect(await getFindingTriageState(getDatabase(), { workspaceId, findingId, actorUserId: ownerId, sessionId: ownerSessionId })).toMatchObject({ suppressed: false, status: 'revoked' });
    expect(await getDatabase().queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM finding_triage_events WHERE finding_id = ?', [findingId])).toEqual({ count: 2 });
  });

  it('rejects cross-tenant risk writes before persistence', async () => {
    await expect(recordFindingRiskAssessment(getDatabase(), {
      workspaceId,
      actorUserId: ownerId,
      sessionId: ownerSessionId,
      findingId: otherFindingId,
      policyVersion: 'provider-risk-v1',
      scoreInput: { severity: 'high', confidence: 0.9, evidenceCoverage: 'partial', staticEvidence: false },
      idempotencyKey: 'risk:cross-tenant:v1',
    })).rejects.toThrow('FINDING_WORKSPACE_MISMATCH');
    expect(await getDatabase().queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM finding_risk_assessments')).toEqual({ count: 0 });
  });
});

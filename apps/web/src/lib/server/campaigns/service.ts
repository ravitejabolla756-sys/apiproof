import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../db/types.js';
import { getDatabase } from '../db/index.js';
import { withPostgresTenantContext, PostgresTenantContextError } from '../db/postgres-tenant-context.js';
import { validateSafeId } from '../validation.js';
import { workspaceRoleCan } from '../workspace-policy.js';
import { findRepositoryMembership } from '../finding-workflow/repository.js';
import {
  CampaignError, type CampaignCreation, type CampaignDetail, type CampaignRepository,
  type CampaignRepositorySelection, type CampaignSummary, type CampaignTransition,
} from './contract.js';
import { campaignDigest, hasCampaignVerificationSchema, loadCampaignChange, readBaselineEvidence, readCampaignFindings } from './evidence.js';

export interface CampaignActor { workspaceId: string; actorUserId: string; sessionId?: string }

function requireActor(actor: CampaignActor): void {
  if (![actor.workspaceId, actor.actorUserId].every((value) => validateSafeId(value).valid)) {
    throw new CampaignError(400, 'CAMPAIGN_INVALID_REQUEST', 'A valid workspace and actor are required.');
  }
}

async function withCampaignAccess<T>(db: DatabaseAdapter, actor: CampaignActor, operation: (tx: DatabaseAdapter) => Promise<T>): Promise<T> {
  requireActor(actor);
  if (db.engine !== 'sqlite') throw new CampaignError(503, 'CAMPAIGN_UNAVAILABLE', 'Campaign storage is unavailable until its approved PostgreSQL migration is installed.');
  try {
    return await withPostgresTenantContext(db, actor.actorUserId, actor.workspaceId, async (tx) => {
      const membership = await findRepositoryMembership(tx, actor.workspaceId, actor.actorUserId);
      if (!membership || !workspaceRoleCan(membership.role, 'provider_rules:review')) {
        throw new CampaignError(403, 'CAMPAIGN_FORBIDDEN', 'Campaign access is not permitted for this workspace member.');
      }
      return operation(tx);
    }, actor.sessionId);
  } catch (error) {
    if (error instanceof CampaignError) throw error;
    if (error instanceof PostgresTenantContextError) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign workspace was not found.');
    throw error;
  }
}

function mapSummary(row: Record<string, unknown>): CampaignSummary {
  return {
    id: String(row.id), workspaceId: String(row.workspace_id), providerId: String(row.provider_id), changeId: String(row.change_id),
    title: String(row.title), sourceUrl: String(row.source_url), sourceType: String(row.source_type), reviewedAt: String(row.reviewed_at),
    reviewStatus: row.review_status === 'verified' ? 'verified' : 'reviewed', severity: row.severity as CampaignSummary['severity'],
    deadline: row.deadline ? String(row.deadline) : null, ownerUserId: row.owner_user_id ? String(row.owner_user_id) : null,
    status: row.status as CampaignSummary['status'], version: Number(row.version), retryCount: Number(row.retry_count),
    createdAt: String(row.created_at), updatedAt: String(row.updated_at), completedAt: row.completed_at ? String(row.completed_at) : null,
  };
}

async function readSummary(tx: DatabaseAdapter, workspaceId: string, id: string): Promise<CampaignSummary> {
  const row = await tx.queryOne<Record<string, unknown>>('SELECT * FROM workspace_campaigns WHERE workspace_id = ? AND id = ?', [workspaceId, id]);
  if (!row) throw new CampaignError(404, 'CAMPAIGN_NOT_FOUND', 'Campaign was not found.');
  return mapSummary(row);
}

export async function getCampaignDetail(id: string, actor: CampaignActor, db: DatabaseAdapter = getDatabase()): Promise<CampaignDetail> {
  if (!validateSafeId(id).valid) throw new CampaignError(400, 'CAMPAIGN_INVALID_REQUEST', 'A valid campaign ID is required.');
  return withCampaignAccess(db, actor, async (tx) => {
    const summary = await readSummary(tx, actor.workspaceId, id);
    const rows = await tx.query<Record<string, unknown>>(`
      SELECT c.repository_id, c.scan_id, c.baseline_sha, c.baseline_completed_at, c.migration_eligible,
             r.full_name
      FROM workspace_campaign_repositories c
      JOIN repositories r ON r.id = c.repository_id AND r.workspace_id = c.workspace_id AND r.lifecycle = 'active'
      WHERE c.workspace_id = ? AND c.campaign_id = ?
      ORDER BY c.repository_id LIMIT 20
    `, [actor.workspaceId, id]);
    const verificationAvailable = await hasCampaignVerificationSchema(tx);
    const repositories: CampaignRepository[] = [];
    for (const row of rows) {
      const target = {
        repository_id: String(row.repository_id), scan_id: String(row.scan_id), baseline_sha: String(row.baseline_sha),
        baseline_completed_at: String(row.baseline_completed_at), migration_eligible: Number(row.migration_eligible), full_name: row.full_name ? String(row.full_name) : null,
      };
      const findings = await readCampaignFindings(tx, summary, target, verificationAvailable);
      const statuses = findings.map((finding) => finding.verificationStatus);
      const status: CampaignRepository['status'] = statuses.length > 0 && statuses.every((value) => value === 'VERIFIED')
        ? 'VERIFIED_RESOLVED' : Number(row.migration_eligible) === 1 ? 'PLAN_AVAILABLE' : 'AFFECTED';
      repositories.push({ repositoryId: target.repository_id, fullName: target.full_name ?? target.repository_id, scanId: target.scan_id,
        baselineSha: target.baseline_sha, severity: summary.severity, deadline: summary.deadline, migrationEligible: Number(row.migration_eligible) === 1,
        status, verificationStatus: findings.some((finding) => finding.verificationStatus === 'UNAVAILABLE') ? 'UNAVAILABLE'
          : findings.some((finding) => finding.verificationStatus === 'UNRESOLVED') ? 'UNRESOLVED'
            : findings.length > 0 && findings.every((finding) => finding.verificationStatus === 'VERIFIED') ? 'VERIFIED' : 'PENDING', findings });
    }
    return { ...summary, repositories, progress: {
      repositoryCount: repositories.length,
      unavailableRepositoryCount: repositories.filter((repository) => repository.verificationStatus === 'UNAVAILABLE').length,
      verifiedRepositoryCount: repositories.filter((repository) => repository.status === 'VERIFIED_RESOLVED').length,
      blockedRepositoryCount: repositories.filter((repository) => repository.status === 'BLOCKED').length,
      plannedRepositoryCount: repositories.filter((repository) => repository.status === 'PLAN_AVAILABLE').length,
    } };
  });
}

export async function listCampaigns(actor: CampaignActor, db: DatabaseAdapter = getDatabase()): Promise<CampaignSummary[]> {
  return withCampaignAccess(db, actor, async (tx) => {
    const rows = await tx.query<Record<string, unknown>>(`
      SELECT * FROM workspace_campaigns
      WHERE workspace_id = ?
      ORDER BY updated_at DESC, id DESC
      LIMIT 20
    `, [actor.workspaceId]);
    return rows.map(mapSummary);
  });
}

export async function createCampaign(input: CampaignCreation, actor: CampaignActor, idempotencyKey: string, db: DatabaseAdapter = getDatabase()): Promise<CampaignDetail> {
  if (!/^[A-Za-z0-9_.-]{1,128}$/.test(idempotencyKey)) throw new CampaignError(400, 'CAMPAIGN_INVALID_REQUEST', 'A valid idempotency key is required.');
  const requestDigest = campaignDigest({ input, workspaceId: actor.workspaceId, actorUserId: actor.actorUserId });
  const campaignId = await withCampaignAccess(db, actor, async (tx) => {
    const existing = await tx.queryOne<{ campaign_id: string; request_digest: string }>(
      'SELECT campaign_id, request_digest FROM workspace_campaign_operations WHERE workspace_id = ? AND actor_user_id = ? AND idempotency_key = ?',
      [actor.workspaceId, actor.actorUserId, idempotencyKey],
    );
    if (existing) {
      if (existing.request_digest !== requestDigest) throw new CampaignError(409, 'CAMPAIGN_IDEMPOTENCY_CONFLICT', 'The idempotency key was already used for another request.');
      return existing.campaign_id;
    }
    const change = await loadCampaignChange(actor.workspaceId, input.providerId, input.changeId);
    if (input.ownerUserId) {
      const owner = await tx.queryOne<{ id: string }>('SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [actor.workspaceId, input.ownerUserId]);
      if (!owner) throw new CampaignError(400, 'CAMPAIGN_OWNER_UNAVAILABLE', 'The selected campaign owner is not a workspace member.');
    }
    const evidence = [] as Array<{ selection: CampaignRepositorySelection; baseline: Awaited<ReturnType<typeof readBaselineEvidence>>; fullName: string }>;
    for (const selection of input.repositories) {
      const repository = await tx.queryOne<{ full_name: string | null }>(
        "SELECT full_name FROM repositories WHERE id = ? AND workspace_id = ? AND lifecycle = 'active'", [selection.repositoryId, actor.workspaceId],
      );
      if (!repository) throw new CampaignError(404, 'CAMPAIGN_REPOSITORY_NOT_FOUND', 'A selected repository is not available in this workspace.');
      evidence.push({ selection, baseline: await readBaselineEvidence(tx, selection, change), fullName: repository.full_name ?? selection.repositoryId });
    }
    const now = new Date().toISOString();
    const id = `cmp_${randomUUID()}`;
    await tx.execute(`INSERT INTO workspace_campaigns
      (workspace_id, id, provider_id, change_id, title, source_url, source_type, reviewed_at, review_status, change_digest, severity, deadline, owner_user_id, status, version, retry_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', 1, 0, ?, ?)`,
      [actor.workspaceId, id, input.providerId, input.changeId, change.title, change.officialSourceUrl, change.sourceType, change.review.reviewedAt, change.review.status,
        campaignDigest(change), change.severity, change.effectiveAt ?? change.removalAt ?? null, input.ownerUserId ?? null, now, now]);
    for (const item of evidence) {
      await tx.execute(`INSERT INTO workspace_campaign_repositories
        (workspace_id, campaign_id, repository_id, scan_id, baseline_sha, baseline_completed_at, migration_eligible)
        VALUES (?, ?, ?, ?, ?, ?, ?)`, [actor.workspaceId, id, item.selection.repositoryId, item.selection.scanId, item.selection.sha, item.baseline.completedAt, item.baseline.migrationEligible ? 1 : 0]);
      for (const findingId of item.baseline.findingIds) await tx.execute(
        'INSERT INTO workspace_campaign_findings (workspace_id, campaign_id, repository_id, finding_id) VALUES (?, ?, ?, ?)',
        [actor.workspaceId, id, item.selection.repositoryId, findingId],
      );
    }
    await tx.execute(`INSERT INTO workspace_campaign_operations (workspace_id, actor_user_id, idempotency_key, request_digest, campaign_id, applied_version, created_at)
      VALUES (?, ?, ?, ?, ?, 1, ?)`, [actor.workspaceId, actor.actorUserId, idempotencyKey, requestDigest, id, now]);
    return id;
  });
  return getCampaignDetail(campaignId, actor, db);
}

function nextCampaignStatus(current: CampaignSummary['status'], action: CampaignTransition['action']): CampaignSummary['status'] {
  if (action === 'cancel') {
    if (current === 'COMPLETED' || current === 'CANCELED') throw new CampaignError(409, 'CAMPAIGN_STATE_CONFLICT', 'The campaign cannot be canceled in its current state.');
    return 'CANCELED';
  }
  if (action === 'start') {
    if (current !== 'DRAFT' && current !== 'ACTIVE') throw new CampaignError(409, 'CAMPAIGN_STATE_CONFLICT', 'Only a draft or active campaign can be started.');
    return 'IN_PROGRESS';
  }
  if (action === 'refresh') {
    if (!['ACTIVE', 'IN_PROGRESS', 'PARTIALLY_RESOLVED', 'BLOCKED'].includes(current)) throw new CampaignError(409, 'CAMPAIGN_STATE_CONFLICT', 'The campaign cannot be refreshed in its current state.');
    return 'IN_PROGRESS';
  }
  if (action === 'retry') {
    if (current !== 'BLOCKED') throw new CampaignError(409, 'CAMPAIGN_STATE_CONFLICT', 'Only blocked campaigns can be retried.');
    return 'IN_PROGRESS';
  }
  if (action === 'complete') {
    if (!['IN_PROGRESS', 'PARTIALLY_RESOLVED'].includes(current)) throw new CampaignError(409, 'CAMPAIGN_STATE_CONFLICT', 'Only an active campaign can be completed.');
    return 'COMPLETED';
  }
  return current;
}

async function assertCampaignComplete(tx: DatabaseAdapter, summary: CampaignSummary): Promise<void> {
  if (!(await hasCampaignVerificationSchema(tx))) throw new CampaignError(503, 'CAMPAIGN_VERIFICATION_UNAVAILABLE', 'Completion requires the approved verification schema.');
  const rows = await tx.query<Record<string, unknown>>('SELECT repository_id, scan_id, baseline_sha, baseline_completed_at, migration_eligible FROM workspace_campaign_repositories WHERE workspace_id = ? AND campaign_id = ?', [summary.workspaceId, summary.id]);
  if (rows.length === 0) throw new CampaignError(409, 'CAMPAIGN_NOT_READY', 'A campaign must contain repositories before completion.');
  for (const row of rows) {
    const target = { repository_id: String(row.repository_id), scan_id: String(row.scan_id), baseline_sha: String(row.baseline_sha), baseline_completed_at: String(row.baseline_completed_at), migration_eligible: Number(row.migration_eligible), full_name: null };
    const findings = await readCampaignFindings(tx, summary, target, true);
    if (!findings.length || findings.some((finding) => finding.verificationStatus !== 'VERIFIED')) throw new CampaignError(409, 'CAMPAIGN_NOT_READY', 'Every selected finding requires complete post-patch verification before completion.');
  }
}

export async function transitionCampaign(id: string, transition: CampaignTransition, actor: CampaignActor, idempotencyKey: string, db: DatabaseAdapter = getDatabase()): Promise<CampaignDetail> {
  if (!validateSafeId(id).valid || !/^[A-Za-z0-9_.-]{1,128}$/.test(idempotencyKey)) throw new CampaignError(400, 'CAMPAIGN_INVALID_REQUEST', 'A valid campaign and idempotency key are required.');
  const campaignId = await withCampaignAccess(db, actor, async (tx) => {
    const requestDigest = campaignDigest({ id, transition, workspaceId: actor.workspaceId, actorUserId: actor.actorUserId });
    const prior = await tx.queryOne<{ campaign_id: string; request_digest: string }>('SELECT campaign_id, request_digest FROM workspace_campaign_operations WHERE workspace_id = ? AND actor_user_id = ? AND idempotency_key = ?', [actor.workspaceId, actor.actorUserId, idempotencyKey]);
    if (prior) {
      if (prior.request_digest !== requestDigest) throw new CampaignError(409, 'CAMPAIGN_IDEMPOTENCY_CONFLICT', 'The idempotency key was already used for another request.');
      return prior.campaign_id;
    }
    const current = await readSummary(tx, actor.workspaceId, id);
    if (current.version !== transition.expectedVersion) throw new CampaignError(409, 'CAMPAIGN_VERSION_CONFLICT', 'The campaign changed since it was read.');
    if (transition.action === 'assign_owner') {
      const owner = await tx.queryOne<{ id: string }>('SELECT id FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [actor.workspaceId, transition.ownerUserId]);
      if (!owner) throw new CampaignError(400, 'CAMPAIGN_OWNER_UNAVAILABLE', 'The selected campaign owner is not a workspace member.');
    }
    const status = transition.action === 'assign_owner' ? current.status : nextCampaignStatus(current.status, transition.action);
    if (transition.action === 'complete') await assertCampaignComplete(tx, current);
    const now = new Date().toISOString();
    const updated = await tx.execute(`UPDATE workspace_campaigns SET status = ?, owner_user_id = ?, version = version + 1,
      retry_count = CASE WHEN ? = 'retry' THEN retry_count + 1 ELSE retry_count END,
      completed_at = CASE WHEN ? = 'COMPLETED' THEN ? ELSE completed_at END, updated_at = ?
      WHERE workspace_id = ? AND id = ? AND version = ?`, [status, transition.action === 'assign_owner' ? transition.ownerUserId : current.ownerUserId, transition.action, status, status === 'COMPLETED' ? now : null, now, actor.workspaceId, id, transition.expectedVersion]);
    if (updated.changes !== 1) throw new CampaignError(409, 'CAMPAIGN_VERSION_CONFLICT', 'The campaign changed since it was read.');
    await tx.execute('INSERT INTO workspace_campaign_operations (workspace_id, actor_user_id, idempotency_key, request_digest, campaign_id, applied_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', [actor.workspaceId, actor.actorUserId, idempotencyKey, requestDigest, id, transition.expectedVersion + 1, now]);
    return id;
  });
  return getCampaignDetail(campaignId, actor, db);
}

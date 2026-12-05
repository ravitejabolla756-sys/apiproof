import { randomUUID } from 'node:crypto';
import type { DatabaseAdapter } from '../db/types.js';
import { getDatabase } from '../db/index.js';
import { withPostgresTenantContext, PostgresTenantContextError } from '../db/postgres-tenant-context.js';
import { validateSafeId } from '../validation.js';
import { workspaceRoleCan } from '../workspace-policy.js';

export type OrganizationNotificationEvent = 'security' | 'findings' | 'scan_failure' | 'migration' | 'provider_change';
export type OrganizationNotificationChannel = 'in_app' | 'email' | 'slack';

export interface OrganizationNotificationPreviewInput {
  workspaceId: string;
  actorUserId: string;
  repositoryId: string;
  eventType: OrganizationNotificationEvent;
  subjectId: string;
  severity?: 'low' | 'medium' | 'high' | 'critical';
  sessionId?: string;
}

export interface OrganizationNotificationDecision {
  channel: OrganizationNotificationChannel;
  enabled: boolean;
  delivery: 'preview_only' | 'not_configured' | 'blocked';
}

export interface OrganizationNotificationPreview {
  id: string;
  workspaceId: string;
  repositoryId: string;
  eventType: OrganizationNotificationEvent;
  subjectId: string;
  decisions: OrganizationNotificationDecision[];
  createdAt: string;
}

export interface OrganizationNotificationPreviewReader {
  workspaceId: string;
  actorUserId: string;
  repositoryId?: string;
  sessionId?: string;
}

export interface OrganizationNotificationDigestPreview {
  workspaceId: string;
  period: { from: string | null; to: string | null };
  repositoryId: string | null;
  evidence: { source: 'persisted_preview_records'; delivery: 'disabled'; complete: boolean; recordCount: number };
  eventCounts: Record<string, number>;
  channelCounts: Record<OrganizationNotificationChannel, { previewOnly: number; blocked: number; notConfigured: number }>;
}

function invalid(): never { throw new Error('ORGANIZATION_NOTIFICATION_INVALID_INPUT'); }

function validateInput(input: OrganizationNotificationPreviewInput): void {
  if (![input.workspaceId, input.actorUserId, input.repositoryId, input.subjectId].every((value) => validateSafeId(value).valid)) invalid();
  if (!['security', 'findings', 'scan_failure', 'migration', 'provider_change'].includes(input.eventType)) invalid();
  if (input.severity && !['low', 'medium', 'high', 'critical'].includes(input.severity)) invalid();
}

export async function previewOrganizationNotification(
  input: OrganizationNotificationPreviewInput,
  db: DatabaseAdapter = getDatabase(),
): Promise<OrganizationNotificationPreview> {
  validateInput(input);
  if (db.engine !== 'sqlite') throw new Error('ORGANIZATION_NOTIFICATION_UNAVAILABLE');
  try {
    return await withPostgresTenantContext(db, input.actorUserId, input.workspaceId, async (tx) => {
      const member = await tx.queryOne<{ role: string }>(
        'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [input.workspaceId, input.actorUserId],
      );
      if (!member || !workspaceRoleCan(member.role, 'audit:read')) throw new Error('ORGANIZATION_NOTIFICATION_FORBIDDEN');
      const repository = await tx.queryOne<{ id: string }>(
        "SELECT id FROM repositories WHERE id = ? AND workspace_id = ? AND lifecycle = 'active'", [input.repositoryId, input.workspaceId],
      );
      if (!repository) throw new Error('ORGANIZATION_NOTIFICATION_NOT_FOUND');
      const policies = await tx.query<{ channel: OrganizationNotificationChannel; enabled: number | boolean; minimum_severity: string | null }>(
        'SELECT channel, enabled, minimum_severity FROM organization_notification_preview_policies WHERE workspace_id = ?', [input.workspaceId],
      );
      const configured = new Map(policies.map((policy) => [policy.channel, policy]));
      const channels: OrganizationNotificationChannel[] = ['in_app', 'email', 'slack'];
      const severityOrder = { low: 0, medium: 1, high: 2, critical: 3 };
      const decisions = channels.map((channel): OrganizationNotificationDecision => {
        const policy = configured.get(channel);
        const minimum = policy?.minimum_severity as keyof typeof severityOrder | null | undefined;
        const meetsSeverity = !input.severity || !minimum || severityOrder[input.severity] >= severityOrder[minimum];
        if (!policy && channel !== 'in_app') return { channel, enabled: false, delivery: 'not_configured' };
        if (!meetsSeverity || policy?.enabled === false || policy?.enabled === 0) return { channel, enabled: false, delivery: 'blocked' };
        return { channel, enabled: true, delivery: 'preview_only' };
      });
      const id = `onp_${randomUUID()}`;
      const createdAt = new Date().toISOString();
      await tx.execute(`INSERT INTO organization_notification_preview_records
        (id, workspace_id, actor_user_id, repository_id, event_type, subject_id, decisions_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, input.workspaceId, input.actorUserId, input.repositoryId, input.eventType, input.subjectId, JSON.stringify(decisions), createdAt]);
      return { id, workspaceId: input.workspaceId, repositoryId: input.repositoryId, eventType: input.eventType, subjectId: input.subjectId, decisions, createdAt };
    }, input.sessionId);
  } catch (error) {
    if (error instanceof PostgresTenantContextError) throw new Error('ORGANIZATION_NOTIFICATION_NOT_FOUND', { cause: error });
    throw error;
  }
}

function parseStoredDecisions(value: string): OrganizationNotificationDecision[] {
  try {
    const raw = JSON.parse(value) as unknown;
    if (!Array.isArray(raw)) return [];
    return raw.filter((item): item is OrganizationNotificationDecision => {
      if (!item || typeof item !== 'object') return false;
      const candidate = item as Record<string, unknown>;
      return ['in_app', 'email', 'slack'].includes(String(candidate.channel))
        && typeof candidate.enabled === 'boolean'
        && ['preview_only', 'not_configured', 'blocked'].includes(String(candidate.delivery));
    });
  } catch {
    return [];
  }
}

export async function listOrganizationNotificationPreviews(
  input: OrganizationNotificationPreviewReader,
  db: DatabaseAdapter = getDatabase(),
): Promise<OrganizationNotificationPreview[]> {
  if (![input.workspaceId, input.actorUserId].every((value) => validateSafeId(value).valid)
      || (input.repositoryId !== undefined && !validateSafeId(input.repositoryId).valid)) invalid();
  if (db.engine !== 'sqlite') throw new Error('ORGANIZATION_NOTIFICATION_UNAVAILABLE');
  try {
    return await withPostgresTenantContext(db, input.actorUserId, input.workspaceId, async (tx) => {
      const member = await tx.queryOne<{ role: string }>(
        'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [input.workspaceId, input.actorUserId],
      );
      if (!member || !workspaceRoleCan(member.role, 'audit:read')) throw new Error('ORGANIZATION_NOTIFICATION_FORBIDDEN');
      const rows = await tx.query<Record<string, unknown>>(`
        SELECT id, workspace_id, repository_id, event_type, subject_id, decisions_json, created_at
        FROM organization_notification_preview_records
        WHERE workspace_id = ?${input.repositoryId ? ' AND repository_id = ?' : ''}
        ORDER BY created_at DESC, id DESC LIMIT 50
      `, input.repositoryId ? [input.workspaceId, input.repositoryId] : [input.workspaceId]);
      return rows.map((row) => ({
        id: String(row.id), workspaceId: String(row.workspace_id), repositoryId: String(row.repository_id),
        eventType: String(row.event_type) as OrganizationNotificationEvent, subjectId: String(row.subject_id),
        decisions: parseStoredDecisions(String(row.decisions_json)), createdAt: String(row.created_at),
      }));
    }, input.sessionId);
  } catch (error) {
    if (error instanceof PostgresTenantContextError) throw new Error('ORGANIZATION_NOTIFICATION_NOT_FOUND', { cause: error });
    throw error;
  }
}

export async function summarizeOrganizationNotificationPreviews(
  input: OrganizationNotificationPreviewReader & { from?: string; to?: string },
  db: DatabaseAdapter = getDatabase(),
): Promise<OrganizationNotificationDigestPreview> {
  if (![input.workspaceId, input.actorUserId].every((value) => validateSafeId(value).valid)
      || (input.repositoryId !== undefined && !validateSafeId(input.repositoryId).valid)) invalid();
  const validateDate = (value: string | undefined): string | undefined => {
    if (value === undefined) return undefined;
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) invalid();
    return new Date(value).toISOString();
  };
  const from = validateDate(input.from);
  const to = validateDate(input.to);
  if (from && to && from >= to) throw new Error('ORGANIZATION_NOTIFICATION_INVALID_PERIOD');
  if (db.engine !== 'sqlite') throw new Error('ORGANIZATION_NOTIFICATION_UNAVAILABLE');
  try {
    return await withPostgresTenantContext(db, input.actorUserId, input.workspaceId, async (tx) => {
      const member = await tx.queryOne<{ role: string }>(
        'SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [input.workspaceId, input.actorUserId],
      );
      if (!member || !workspaceRoleCan(member.role, 'audit:read')) throw new Error('ORGANIZATION_NOTIFICATION_FORBIDDEN');
      const clauses = ['workspace_id = ?'];
      const params: string[] = [input.workspaceId];
      if (input.repositoryId) { clauses.push('repository_id = ?'); params.push(input.repositoryId); }
      if (from) { clauses.push('created_at >= ?'); params.push(from); }
      if (to) { clauses.push('created_at < ?'); params.push(to); }
      const rows = await tx.query<{ event_type: string; decisions_json: string }>(
        `SELECT event_type, decisions_json FROM organization_notification_preview_records WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC, id DESC LIMIT 101`, params,
      );
      const eventCounts: Record<string, number> = {};
      const channelCounts: OrganizationNotificationDigestPreview['channelCounts'] = {
        in_app: { previewOnly: 0, blocked: 0, notConfigured: 0 }, email: { previewOnly: 0, blocked: 0, notConfigured: 0 }, slack: { previewOnly: 0, blocked: 0, notConfigured: 0 },
      };
      for (const row of rows.slice(0, 100)) {
        eventCounts[row.event_type] = (eventCounts[row.event_type] ?? 0) + 1;
        for (const decision of parseStoredDecisions(row.decisions_json)) {
          if (decision.delivery === 'preview_only') channelCounts[decision.channel].previewOnly += 1;
          else if (decision.delivery === 'blocked') channelCounts[decision.channel].blocked += 1;
          else channelCounts[decision.channel].notConfigured += 1;
        }
      }
      return {
        workspaceId: input.workspaceId, period: { from: from ?? null, to: to ?? null }, repositoryId: input.repositoryId ?? null,
        evidence: { source: 'persisted_preview_records', delivery: 'disabled', complete: rows.length <= 100, recordCount: Math.min(rows.length, 100) }, eventCounts, channelCounts,
      };
    }, input.sessionId);
  } catch (error) {
    if (error instanceof PostgresTenantContextError) throw new Error('ORGANIZATION_NOTIFICATION_NOT_FOUND', { cause: error });
    throw error;
  }
}

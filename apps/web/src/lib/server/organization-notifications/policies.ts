import type { DatabaseAdapter } from '../db/types.js';
import { getDatabase } from '../db/index.js';
import { withPostgresTenantContext, PostgresTenantContextError } from '../db/postgres-tenant-context.js';
import { recordWorkspaceAuditEvent } from '../organization-service.js';
import { validateSafeId } from '../validation.js';
import { workspaceRoleCan } from '../workspace-policy.js';

export type NotificationPolicyChannel = 'in_app' | 'email' | 'slack';
export type NotificationPolicySeverity = 'low' | 'medium' | 'high' | 'critical';
export type OrganizationNotificationPolicy = {
  channel: NotificationPolicyChannel;
  enabled: boolean;
  minimumSeverity: NotificationPolicySeverity | null;
  providerId: string | null;
  repositoryId: string | null;
};

type PolicyInput = OrganizationNotificationPolicy;
const CHANNELS: readonly NotificationPolicyChannel[] = ['in_app', 'email', 'slack'];
const SEVERITIES: readonly NotificationPolicySeverity[] = ['low', 'medium', 'high', 'critical'];

export function parseNotificationPolicies(value: unknown): PolicyInput[] {
  if (!Array.isArray(value) || value.length > CHANNELS.length) throw new Error('ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT');
  const seen = new Set<string>();
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT');
    const candidate = item as Record<string, unknown>;
    if (typeof candidate.channel !== 'string' || !CHANNELS.includes(candidate.channel as NotificationPolicyChannel) || seen.has(candidate.channel)) {
      throw new Error('ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT');
    }
    seen.add(candidate.channel);
    if (typeof candidate.enabled !== 'boolean') throw new Error('ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT');
    const minimumSeverity = candidate.minimumSeverity === null || candidate.minimumSeverity === undefined ? null : candidate.minimumSeverity;
    if (minimumSeverity !== null && (typeof minimumSeverity !== 'string' || !SEVERITIES.includes(minimumSeverity as NotificationPolicySeverity))) throw new Error('ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT');
    const parseOptionalId = (value: unknown): string | null => value === null || value === undefined ? null : typeof value === 'string' && validateSafeId(value).valid ? value : (() => { throw new Error('ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT'); })();
    return { channel: candidate.channel as NotificationPolicyChannel, enabled: candidate.enabled, minimumSeverity: minimumSeverity as NotificationPolicySeverity | null, providerId: parseOptionalId(candidate.providerId), repositoryId: parseOptionalId(candidate.repositoryId) };
  });
}

function requireInput(workspaceId: string, actorUserId: string): void {
  if (!validateSafeId(workspaceId).valid || !validateSafeId(actorUserId).valid) throw new Error('ORGANIZATION_NOTIFICATION_POLICY_INVALID_INPUT');
}

async function withPolicyAccess<T>(db: DatabaseAdapter, workspaceId: string, actorUserId: string, sessionId: string | undefined, write: boolean, operation: (tx: DatabaseAdapter) => Promise<T>): Promise<T> {
  requireInput(workspaceId, actorUserId);
  if (db.engine !== 'sqlite') throw new Error('ORGANIZATION_NOTIFICATION_POLICY_UNAVAILABLE');
  try {
    return await withPostgresTenantContext(db, actorUserId, workspaceId, async (tx) => {
      const member = await tx.queryOne<{ role: string }>('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, actorUserId]);
      if (!member || (write && !workspaceRoleCan(member.role, 'workspace:manage_settings')) || (!write && !workspaceRoleCan(member.role, 'audit:read'))) throw new Error('ORGANIZATION_NOTIFICATION_POLICY_FORBIDDEN');
      return operation(tx);
    }, sessionId);
  } catch (error) {
    if (error instanceof PostgresTenantContextError) throw new Error('ORGANIZATION_NOTIFICATION_POLICY_NOT_FOUND', { cause: error });
    throw error;
  }
}

export async function listOrganizationNotificationPolicies(input: { workspaceId: string; actorUserId: string; sessionId?: string }, db: DatabaseAdapter = getDatabase()): Promise<OrganizationNotificationPolicy[]> {
  return withPolicyAccess(db, input.workspaceId, input.actorUserId, input.sessionId, false, async (tx) => {
    const rows = await tx.query<Record<string, unknown>>('SELECT channel, enabled, minimum_severity, provider_id, repository_id FROM organization_notification_preview_policies WHERE workspace_id = ? ORDER BY channel', [input.workspaceId]);
    return rows.map((row) => ({ channel: String(row.channel) as NotificationPolicyChannel, enabled: Boolean(row.enabled), minimumSeverity: row.minimum_severity === null ? null : String(row.minimum_severity) as NotificationPolicySeverity, providerId: row.provider_id === null ? null : String(row.provider_id), repositoryId: row.repository_id === null ? null : String(row.repository_id) }));
  });
}

export async function updateOrganizationNotificationPolicies(input: { workspaceId: string; actorUserId: string; sessionId?: string; policies: readonly PolicyInput[] }, db: DatabaseAdapter = getDatabase()): Promise<OrganizationNotificationPolicy[]> {
  const policies = parseNotificationPolicies(input.policies);
  return withPolicyAccess(db, input.workspaceId, input.actorUserId, input.sessionId, true, async (tx) => {
    for (const policy of policies) {
      if (policy.repositoryId) {
        const repository = await tx.queryOne<{ id: string }>("SELECT id FROM repositories WHERE id = ? AND workspace_id = ? AND lifecycle = 'active'", [policy.repositoryId, input.workspaceId]);
        if (!repository) throw new Error('ORGANIZATION_NOTIFICATION_POLICY_REPOSITORY_NOT_FOUND');
      }
      await tx.execute(`INSERT INTO organization_notification_preview_policies (workspace_id, channel, enabled, minimum_severity, provider_id, repository_id)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(workspace_id, channel) DO UPDATE SET enabled = excluded.enabled, minimum_severity = excluded.minimum_severity, provider_id = excluded.provider_id, repository_id = excluded.repository_id`, [input.workspaceId, policy.channel, policy.enabled ? 1 : 0, policy.minimumSeverity, policy.providerId, policy.repositoryId]);
    }
    await recordWorkspaceAuditEvent(tx, input.workspaceId, input.actorUserId, 'notification.policy_updated', 'workspace', input.workspaceId, { channels: policies.map((policy) => policy.channel), delivery: 'preview_only' });
    return listOrganizationNotificationPolicies({
      workspaceId: input.workspaceId,
      actorUserId: input.actorUserId,
      ...(input.sessionId ? { sessionId: input.sessionId } : {}),
    }, tx);
  });
}

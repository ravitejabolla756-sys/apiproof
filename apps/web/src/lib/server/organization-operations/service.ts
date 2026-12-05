import type { DatabaseAdapter } from '../db/types.js';
import { getDatabase } from '../db/index.js';
import { withPostgresTenantContext } from '../db/postgres-tenant-context.js';
import { validateSafeId } from '../validation.js';
import { workspaceRoleCan } from '../workspace-policy.js';
import { getWorkspaceUsageSummary } from '../billing/service.js';

type EvidenceStatus = 'measured' | 'unavailable';

export interface OrganizationOperationsOverview {
  workspaceId: string;
  generatedAt: string;
  evidence: { source: 'persisted_workspace_records'; status: EvidenceStatus };
  risk: { status: EvidenceStatus; activeRepositories: number; completedRepositories: number; openFindings: number; criticalFindings: number };
  campaigns: { status: EvidenceStatus; total: number; byStatus: Record<string, number> };
  notifications: { status: EvidenceStatus; previewRecords: number; delivery: 'disabled' };
  audit: { status: EvidenceStatus; recentEvents: number; redacted: true };
  usage: { status: EvidenceStatus; planId: string | null; subscriptionStatus: string | null; metrics: Record<string, { current: number; limit: number | null; allowed: boolean }> };
}

export async function readOrganizationOperations(
  workspaceId: string,
  actorUserId: string,
  db: DatabaseAdapter = getDatabase(),
): Promise<OrganizationOperationsOverview> {
  if (!validateSafeId(workspaceId).valid || !validateSafeId(actorUserId).valid) throw new Error('OPERATIONS_INVALID_INPUT');
  if (db.engine !== 'sqlite') throw new Error('OPERATIONS_UNAVAILABLE');
  return withPostgresTenantContext(db, actorUserId, workspaceId, async (tx) => {
    const member = await tx.queryOne<{ role: string }>('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [workspaceId, actorUserId]);
    if (!member || !workspaceRoleCan(member.role, 'workspace:read')) throw new Error('OPERATIONS_FORBIDDEN');
    const risk = await tx.queryOne<{ active_repositories: number; completed_repositories: number; open_findings: number; critical_findings: number }>(`SELECT
      (SELECT COUNT(*) FROM repositories WHERE workspace_id = ? AND lifecycle = 'active') AS active_repositories,
      (SELECT COUNT(DISTINCT r.id) FROM repositories r JOIN scans s ON s.repository_id = r.id WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed') AS completed_repositories,
      (SELECT COUNT(*) FROM findings f JOIN repositories r ON r.id = f.repository_id JOIN scans s ON s.id = f.scan_id WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed' AND f.status <> 'resolved') AS open_findings,
      (SELECT COUNT(*) FROM findings f JOIN repositories r ON r.id = f.repository_id JOIN scans s ON s.id = f.scan_id WHERE r.workspace_id = ? AND r.lifecycle = 'active' AND s.status = 'completed' AND f.status <> 'resolved' AND f.severity = 'critical') AS critical_findings`, [workspaceId, workspaceId, workspaceId, workspaceId]);

    let campaigns: OrganizationOperationsOverview['campaigns'] = { status: 'unavailable', total: 0, byStatus: {} };
    try {
      const rows = await tx.query<{ status: string; count: number }>('SELECT status, COUNT(*) AS count FROM workspace_campaigns WHERE workspace_id = ? GROUP BY status', [workspaceId]);
      campaigns = { status: 'measured', total: rows.reduce((sum, row) => sum + Number(row.count), 0), byStatus: Object.fromEntries(rows.map((row) => [row.status, Number(row.count)])) };
    } catch { /* optional local campaign storage is not installed */ }

    let notifications: OrganizationOperationsOverview['notifications'] = { status: 'unavailable', previewRecords: 0, delivery: 'disabled' };
    try {
      const row = await tx.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM organization_notification_preview_records WHERE workspace_id = ?', [workspaceId]);
      notifications = { status: 'measured', previewRecords: Number(row?.count ?? 0), delivery: 'disabled' };
    } catch { /* optional local notification storage is not installed */ }

    let audit: OrganizationOperationsOverview['audit'] = { status: 'unavailable', recentEvents: 0, redacted: true };
    if (workspaceRoleCan(member.role, 'audit:read')) {
      try {
        const row = await tx.queryOne<{ count: number }>(`SELECT COUNT(*) AS count FROM workspace_audit_events WHERE workspace_id = ? AND created_at >= ?`, [workspaceId, new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()]);
        audit = { status: 'measured', recentEvents: Number(row?.count ?? 0), redacted: true };
      } catch { /* optional local audit storage is not installed */ }
    }
    let usage: OrganizationOperationsOverview['usage'] = { status: 'unavailable', planId: null, subscriptionStatus: null, metrics: {} };
    try {
      const subscription = await tx.queryOne<{ plan_id: string }>('SELECT plan_id FROM workspace_subscriptions WHERE workspace_id = ?', [workspaceId]);
      if (subscription) {
        const summary = await getWorkspaceUsageSummary(workspaceId, tx);
        usage = { status: 'measured', planId: subscription.plan_id, subscriptionStatus: summary.subscription.status, metrics: summary.metrics };
      }
    } catch { /* optional billing/usage storage is not installed */ }
    return {
      workspaceId,
      generatedAt: new Date().toISOString(),
      evidence: { source: 'persisted_workspace_records', status: 'measured' },
      risk: { status: 'measured', activeRepositories: Number(risk?.active_repositories ?? 0), completedRepositories: Number(risk?.completed_repositories ?? 0), openFindings: Number(risk?.open_findings ?? 0), criticalFindings: Number(risk?.critical_findings ?? 0) },
      campaigns, notifications, audit, usage,
    };
  });
}

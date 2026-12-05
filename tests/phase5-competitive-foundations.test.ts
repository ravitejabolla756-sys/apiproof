import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseCodeowners, findCodeownersForPath, selectCodeownersLocation } from '../packages/analyzers/src/codeowners/index.js';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { createUserAsync } from '../apps/web/src/lib/server/auth.js';
import { createSession } from '../apps/web/src/lib/server/auth.js';
import { getDefaultWorkspaceForUser } from '../apps/web/src/lib/server/workspace-service.js';
import { getWorkspaceUsageSummary, recordWorkspaceUsage } from '../apps/web/src/lib/server/billing/service.js';
import { listOrganizationNotificationPreviews, previewOrganizationNotification, summarizeOrganizationNotificationPreviews } from '../apps/web/src/lib/server/organization-notifications/preview.js';
import { GET as riskGet } from '../apps/web/src/app/api/workspace/risk/route.js';
import { GET as notificationPreviewGet } from '../apps/web/src/app/api/workspace/notifications/preview/route.js';
import { GET as operationsGet } from '../apps/web/src/app/api/workspace/operations/route.js';
import { readOrganizationOperations } from '../apps/web/src/lib/server/organization-operations/service.js';

const TEST_DB_PATH = path.resolve('.tmp/test-phase5-foundations.db');

describe('Phase 5 competitive foundations', () => {
  beforeEach(() => {
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    initDatabase(TEST_DB_PATH);
  });

  afterEach(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  });

  it('applies CODEOWNERS last-match precedence and rejects unsafe owner input', () => {
    const parsed = parseCodeowners([
      '* @security-team',
      '/src/** @platform-team',
      '/src/payments/** @payments-team # sensitive area',
      '/src/private/** https://attacker.example',
    ].join('\n'));
    expect(parsed.status).toBe('parsed');
    if (parsed.status !== 'parsed') return;
    expect(findCodeownersForPath(parsed, 'src/payments/checkout.ts')).toEqual({
      status: 'matched', owners: ['@payments-team'], line: 3,
    });
    expect(findCodeownersForPath(parsed, 'src/private/key.ts')).toEqual({
      status: 'matched', owners: ['@platform-team'], line: 2,
    });
    expect(findCodeownersForPath(parsed, 'docs/readme.md')).toEqual({
      status: 'matched', owners: ['@security-team'], line: 1,
    });
    expect(selectCodeownersLocation(new Set(['CODEOWNERS', '.github/CODEOWNERS']))).toBe('.github/CODEOWNERS');
  });

  it('bounds CODEOWNERS matching and path input', () => {
    const parsed = parseCodeowners('**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/**/** @team');
    expect(parsed.status).toBe('parsed');
    expect(findCodeownersForPath(parsed, `${'a/'.repeat(70)}file.ts`).status).toBe('invalid_path');
    expect(findCodeownersForPath(parseCodeowners(null), 'file.ts')).toEqual({ status: 'missing' });
  });

  it('deduplicates keyed usage events within a billing period', async () => {
    const user = await createUserAsync('phase5-metering@apiproof.test', 'Pass123!#$', 'Phase 5 Metering');
    const workspace = await getDefaultWorkspaceForUser(user.id);
    await recordWorkspaceUsage(workspace.id, 'active_users', user.id);
    await recordWorkspaceUsage(workspace.id, 'active_users', user.id);
    const summary = await getWorkspaceUsageSummary(workspace.id);
    expect(summary.metrics.activeUsers.current).toBe(1);
  });

  it('records tenant-scoped notification decisions without delivering externally', async () => {
    const user = await createUserAsync('phase5-notification@apiproof.test', 'Pass123!#$', 'Phase 5 Notification');
    const workspace = await getDefaultWorkspaceForUser(user.id);
    const repositoryId = 'repo_phase5_notification';
    await getDatabase().execute(`
      INSERT INTO repositories (id, workspace_id, owner, name, full_name, github_repository_id, default_branch, status, created_at)
      VALUES (?, ?, 'synthetic', 'notification', 'synthetic/notification', 'gh_notification', 'main', 'active', CURRENT_TIMESTAMP)
    `, [repositoryId, workspace.id]);
    const preview = await previewOrganizationNotification({ workspaceId: workspace.id, actorUserId: user.id, repositoryId, eventType: 'findings', subjectId: 'finding_phase5', severity: 'high' });
    expect(preview.decisions).toEqual([
      { channel: 'in_app', enabled: true, delivery: 'preview_only' },
      { channel: 'email', enabled: false, delivery: 'not_configured' },
      { channel: 'slack', enabled: false, delivery: 'not_configured' },
    ]);
    expect(await getDatabase().queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM organization_notification_preview_records WHERE workspace_id = ?', [workspace.id])).toMatchObject({ count: 1 });
    await expect(listOrganizationNotificationPreviews({ workspaceId: workspace.id, actorUserId: user.id })).resolves.toMatchObject([{ id: preview.id, repositoryId, eventType: 'findings' }]);
    await expect(summarizeOrganizationNotificationPreviews({ workspaceId: workspace.id, actorUserId: user.id })).resolves.toMatchObject({
      evidence: { source: 'persisted_preview_records', delivery: 'disabled', complete: true, recordCount: 1 },
      eventCounts: { findings: 1 }, channelCounts: { in_app: { previewOnly: 1 }, email: { notConfigured: 1 }, slack: { notConfigured: 1 } },
    });
    const digestResponse = await notificationPreviewGet(new Request('https://apiproof.test/api/workspace/notifications/preview?mode=digest', { headers: { cookie: `apiproof_session=${createSession(user.id).id}` } }));
    expect(digestResponse.status).toBe(200);
    await expect(digestResponse.json()).resolves.toMatchObject({ digest: { evidence: { delivery: 'disabled', recordCount: 1 }, eventCounts: { findings: 1 } } });
  });

  it('filters organization risk findings using completed-scan evidence', async () => {
    const user = await createUserAsync('phase5-risk@apiproof.test', 'Pass123!#$', 'Phase 5 Risk');
    const workspace = await getDefaultWorkspaceForUser(user.id);
    const db = getDatabase();
    const repositoryId = 'repo_phase5_risk';
    const scanId = 'scan_phase5_risk';
    const now = new Date().toISOString();
    await db.execute(`INSERT INTO repositories (id, workspace_id, owner, name, full_name, github_repository_id, default_branch, status, created_at) VALUES (?, ?, 'synthetic', 'risk', 'synthetic/risk', 'gh_risk', 'main', 'active', ?)`, [repositoryId, workspace.id, now]);
    await db.execute(`INSERT INTO scans (id, repository_id, sha, status, provider, started_at, completed_at) VALUES (?, ?, ?, 'completed', 'github', ?, ?)`, [scanId, repositoryId, 'a'.repeat(40), now, now]);
    const finding = (id: string, severity: string) => db.execute(`INSERT INTO findings (id, scan_id, repository_id, usage_id, change_id, provider, title, description, severity, confidence, file_path, line_number, symbol, status, reason, reason_codes, evidence, created_at) VALUES (?, ?, ?, ?, 'change-risk', 'github', 'Risk finding', 'Synthetic', ?, 0.9, ?, 4, ?, 'open', 'Synthetic evidence', '[]', '{}', ?)`, [id, scanId, repositoryId, `usage-${id}`, severity, `src/${id}.ts`, `call-${id}`, now]);
    await finding('finding_phase5_critical', 'critical');
    await finding('finding_phase5_low', 'low');
    const session = createSession(user.id);
    const response = await riskGet(new Request('https://apiproof.test/api/workspace/risk?severity=critical', { headers: { cookie: `apiproof_session=${session.id}` } }));
    expect(response.status).toBe(200);
    const payload = await response.json() as { findings?: Array<{ id: string; severity: string }> };
    expect(payload.findings).toEqual([{ id: 'finding_phase5_critical', severity: 'critical', repositoryId, repositoryName: 'synthetic/risk', provider: 'github', changeId: 'change-risk', status: 'open', filePath: 'src/finding_phase5_critical.ts', lineNumber: 4, createdAt: now }]);
    await expect(riskGet(new Request('https://apiproof.test/api/workspace/risk?severity=unknown', { headers: { cookie: `apiproof_session=${session.id}` } }))).resolves.toMatchObject({ status: 400 });
  });

  it('composes tenant-scoped organization operations evidence without external actions', async () => {
    const user = await createUserAsync('phase5-operations@apiproof.test', 'Pass123!#$', 'Phase 5 Operations');
    const workspace = await getDefaultWorkspaceForUser(user.id);
    const db = getDatabase();
    const repositoryId = 'repo_phase5_operations';
    const now = new Date().toISOString();
    await db.execute(`INSERT INTO repositories (id, workspace_id, owner, name, full_name, github_repository_id, default_branch, status, created_at) VALUES (?, ?, 'synthetic', 'operations', 'synthetic/operations', 'gh_operations', 'main', 'active', ?)`, [repositoryId, workspace.id, now]);
    await db.execute(`INSERT INTO scans (id, repository_id, sha, status, provider, started_at, completed_at) VALUES (?, ?, ?, 'completed', 'github', ?, ?)`, ['scan_phase5_operations', repositoryId, 'c'.repeat(40), now, now]);
    await db.execute(`INSERT INTO findings (id, scan_id, repository_id, usage_id, change_id, provider, title, description, severity, confidence, file_path, line_number, symbol, status, reason, reason_codes, evidence, created_at) VALUES (?, ?, ?, ?, 'change-operations', 'github', 'Operations finding', 'Synthetic', 'critical', 0.9, 'src/app.ts', 1, 'run', 'open', 'Synthetic evidence', '[]', '{}', ?)`, ['finding_phase5_operations', 'scan_phase5_operations', repositoryId, 'usage_phase5_operations', now]);
    await db.execute(`INSERT INTO workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end, created_at, updated_at) VALUES (?, 'free', 'active', ?, ?, ?, ?)`, [workspace.id, now, new Date(Date.now() + 31 * 24 * 60 * 60 * 1000).toISOString(), now, now]);
    const overview = await readOrganizationOperations(workspace.id, user.id);
    expect(overview.risk).toMatchObject({ status: 'measured', completedRepositories: 1, openFindings: 1, criticalFindings: 1 });
    expect(overview.notifications.delivery).toBe('disabled');
    expect(overview.usage).toMatchObject({ status: 'measured', planId: 'free', subscriptionStatus: 'active' });
    const response = await operationsGet(new Request('https://apiproof.test/api/workspace/operations', { headers: { cookie: `apiproof_session=${createSession(user.id).id}` } }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ workspaceId: workspace.id, risk: { openFindings: 1 }, notifications: { delivery: 'disabled' } });
    const otherUser = await createUserAsync('phase5-operations-other@apiproof.test', 'Pass123!#$', 'Phase 5 Other Operations');
    const denied = await operationsGet(new Request(`https://apiproof.test/api/workspace/operations?workspaceId=${encodeURIComponent(workspace.id)}`, { headers: { cookie: `apiproof_session=${createSession(otherUser.id).id}` } }));
    expect(denied.status).toBe(404);
  });
});

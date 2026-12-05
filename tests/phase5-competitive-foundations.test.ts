import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { parseCodeowners, findCodeownersForPath, selectCodeownersLocation } from '../packages/analyzers/src/codeowners/index.js';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { createUserAsync } from '../apps/web/src/lib/server/auth.js';
import { getDefaultWorkspaceForUser } from '../apps/web/src/lib/server/workspace-service.js';
import { getWorkspaceUsageSummary, recordWorkspaceUsage } from '../apps/web/src/lib/server/billing/service.js';
import { listOrganizationNotificationPreviews, previewOrganizationNotification } from '../apps/web/src/lib/server/organization-notifications/preview.js';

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
  });
});

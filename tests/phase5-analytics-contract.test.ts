import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { analyticsCsv, parseAnalyticsPeriod, readOrganizationAnalytics, type OrganizationAnalytics } from '../apps/web/src/lib/server/organization-analytics/service.js';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { createUserAsync } from '../apps/web/src/lib/server/auth.js';
import { getDefaultWorkspaceForUser } from '../apps/web/src/lib/server/workspace-service.js';

const TEST_DB_PATH = path.resolve('.tmp/test-phase5-analytics.db');

describe('Phase 5 organization analytics contract', () => {
  beforeEach(() => {
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    initDatabase(TEST_DB_PATH);
  });
  afterEach(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
  });

  it('normalizes bounded UTC periods and rejects oversized ranges', () => {
    expect(parseAnalyticsPeriod('2026-01-01T00:00:00.000Z', '2026-01-31T00:00:00.000Z')).toEqual({
      from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T00:00:00.000Z',
    });
    expect(() => parseAnalyticsPeriod('2024-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')).toThrow('ANALYTICS_INVALID_PERIOD');
  });

  it('exports only measured fields in deterministic CSV form', () => {
    const data: OrganizationAnalytics = {
      workspaceId: 'ws_1', period: { from: '2026-01-01T00:00:00.000Z', to: '2026-01-31T00:00:00.000Z' },
      evidence: { source: 'persisted_workspace_records', completeness: 'measured' },
      scans: { total: 2, completed: 1, failed: 1 }, findings: { total: 1, open: 1, resolved: 0, bySeverity: { high: 1 } },
      migrations: { proposed: 1, verified: 0 }, pullRequests: { created: 0, merged: 0 },
      scanDuration: { measured: 1, averageMs: 1000, maxMs: 1000, completeness: 'measured' },
      providerTrends: [{ key: 'github', count: 2 }], repositoryTrends: [{ key: 'repo_1', repositoryId: 'repo_1', repositoryName: 'synthetic/repo', count: 1 }],
      suppression: { suppressed: 0, unsuppressed: 0, active: 0, completeness: 'unavailable' },
    };
    expect(analyticsCsv(data)).toContain('scans_total,2');
    expect(analyticsCsv(data)).toContain('findings_high,1');
    expect(analyticsCsv(data)).not.toContain('latency');
  });

  it('measures bounded scan duration and tenant-scoped provider/repository trends', async () => {
    const user = await createUserAsync('phase5-analytics@apiproof.test', 'Pass123!#$', 'Phase 5 Analytics');
    const workspace = await getDefaultWorkspaceForUser(user.id);
    const db = getDatabase();
    const repositoryId = 'repo_phase5_analytics';
    await db.execute(`INSERT INTO repositories (id, workspace_id, owner, name, full_name, github_repository_id, default_branch, status, created_at)
      VALUES (?, ?, 'synthetic', 'analytics', 'synthetic/analytics', 'gh_analytics', 'main', 'active', ?)`, [repositoryId, workspace.id, '2026-01-05T00:00:00.000Z']);
    await db.execute(`INSERT INTO scans (id, repository_id, sha, status, provider, started_at, completed_at)
      VALUES (?, ?, ?, 'completed', 'github', ?, ?)`, ['scan_phase5_analytics', repositoryId, 'b'.repeat(40), '2026-01-05T00:00:00.000Z', '2026-01-05T00:00:02.000Z']);
    await db.execute(`INSERT INTO findings (id, scan_id, repository_id, usage_id, change_id, provider, title, description, severity, confidence, file_path, line_number, symbol, status, reason, reason_codes, evidence, created_at)
      VALUES (?, ?, ?, ?, 'change-analytics', 'github', 'Analytics finding', 'Synthetic', 'high', 0.9, 'src/app.ts', 1, 'run', 'open', 'Synthetic evidence', '[]', '{}', ?)`, ['finding_phase5_analytics', 'scan_phase5_analytics', repositoryId, 'usage_phase5_analytics', '2026-01-05T00:00:03.000Z']);
    const result = await readOrganizationAnalytics(workspace.id, user.id, parseAnalyticsPeriod('2026-01-01T00:00:00.000Z', '2026-01-31T00:00:00.000Z'));
    expect(result.scanDuration).toMatchObject({ measured: 1, averageMs: 2000, maxMs: 2000, completeness: 'measured' });
    expect(result.providerTrends).toEqual([{ key: 'github', count: 1 }]);
    expect(result.repositoryTrends).toEqual([{ key: repositoryId, repositoryId, repositoryName: 'synthetic/analytics', count: 1 }]);
    expect(result.suppression.completeness).toBe('unavailable');
  });
});

import { describe, expect, it } from 'vitest';
import { analyticsCsv, parseAnalyticsPeriod, type OrganizationAnalytics } from '../apps/web/src/lib/server/organization-analytics/service.js';

describe('Phase 5 organization analytics contract', () => {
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
    };
    expect(analyticsCsv(data)).toContain('scans_total,2');
    expect(analyticsCsv(data)).toContain('findings_high,1');
    expect(analyticsCsv(data)).not.toContain('latency');
  });
});

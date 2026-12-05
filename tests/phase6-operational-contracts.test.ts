import { describe, expect, it } from 'vitest';
import { runPerformanceBenchmark } from '../apps/web/src/lib/server/performance-benchmark.js';
import { buildRecoveryRehearsalPlan, evaluateRecoveryEvidence } from '../apps/web/src/lib/server/recovery-rehearsal.js';
import { evaluatePhase6Integration } from '../apps/web/src/lib/server/phase6-integration.js';

describe('Phase 6 operational contracts', () => {
  it('measures bounded synthetic performance and reports cache effectiveness', async () => {
    const report = await runPerformanceBenchmark({ scenario: 'small', iterations: 4, maxDurationMs: 1_000, operation: (iteration) => ({ durationMs: iteration + 1, cacheHit: iteration > 0 }) });
    expect(report.iterations).toBe(4);
    expect(report.latencyMs.p95).toBe(4);
    expect(report.cacheHitRate).toBe(0.75);
    expect(report.resourceLimitReached).toBe(false);
  });

  it('does not treat incomplete disposable recovery evidence as success', () => {
    const plan = buildRecoveryRehearsalPlan({ sourceDatabase: 'staging-a', targetDatabase: 'restore-b' });
    expect(evaluateRecoveryEvidence(plan, { completed: ['backup', 'restore'], healthcheckPassed: true, tenantIsolationPassed: true, restoredRecordCount: 3 })).toBe('INCOMPLETE');
    expect(evaluateRecoveryEvidence(plan, { completed: plan.steps, healthcheckPassed: true, tenantIsolationPassed: true, restoredRecordCount: 3 })).toBe('PASSED');
  });

  it('requires every integration surface and rejects live writes', () => {
    const surfaces = ['dashboard', 'cli', 'mcp', 'vscode', 'api', 'private-runner', 'export'] as const;
    const evidence = surfaces.map((surface) => ({ surface, contractVerified: true, tenantScoped: true, liveWriteEnabled: false }));
    expect(evaluatePhase6Integration(evidence).status).toBe('READY');
    expect(evaluatePhase6Integration(evidence.map((item) => item.surface === 'api' ? { ...item, liveWriteEnabled: true } : item)).status).toBe('INCOMPLETE');
  });
});

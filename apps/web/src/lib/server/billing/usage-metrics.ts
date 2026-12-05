export const USAGE_METRIC_KEYS = {
  repositories: 'repositories',
  scans: 'scans',
  draft_prs: 'draftPrs',
  active_users: 'activeUsers',
  compatibility_evaluations: 'compatibilityEvaluations',
  migration_generations: 'migrationGenerations',
  verification_executions: 'verificationExecutions',
  api_requests: 'apiRequests',
  monitoring_activity: 'monitoringActivity',
} as const;

export type WorkspaceUsageMetric = keyof typeof USAGE_METRIC_KEYS;
export type LegacyUsageMetric = 'repositories' | 'scans' | 'draft_prs';
export type ExtendedUsageMetric = Exclude<WorkspaceUsageMetric, LegacyUsageMetric>;

export interface BillingPeriod {
  start: string;
  end: string;
}

export function getDefaultPeriod(now: Date): BillingPeriod {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  return {
    start: new Date(Date.UTC(year, month, 1)).toISOString(),
    end: new Date(Date.UTC(year, month + 1, 1)).toISOString(),
  };
}

export function parseBillingPeriod(start: string, end: string): BillingPeriod | undefined {
  const startTime = Date.parse(start);
  const endTime = Date.parse(end);
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime) || startTime >= endTime) return;
  return { start: new Date(startTime).toISOString(), end: new Date(endTime).toISOString() };
}

export function isCurrentBillingPeriod(period: BillingPeriod | undefined, now: Date): boolean {
  if (!period) return false;
  const time = now.toISOString();
  return period.start <= time && time < period.end;
}

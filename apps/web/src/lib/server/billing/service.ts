import crypto from 'node:crypto';
import { getDatabase } from '../db/index.js';
import type { DatabaseAdapter } from '../db/types.js';
import { getPlanDefinition, type PlanDefinition } from './plans.js';
import { reconcileBillingEvent, type BillingWebhookEvent } from './provider.js';
import { getWorkspaceSubscription, type WorkspaceSubscription } from './subscription.js';
import { readUsageCounts, validateUsageResource, writeUsage } from './usage-store.js';
import {
  isCurrentBillingPeriod,
  parseBillingPeriod,
  USAGE_METRIC_KEYS,
  type LegacyUsageMetric,
  type WorkspaceUsageMetric,
} from './usage-metrics.js';

export { getWorkspaceSubscription, persistWorkspaceCustomerId, type WorkspaceSubscription } from './subscription.js';

interface WorkspaceUsageValue {
  current: number;
  limit: number | null;
  allowed: boolean;
}

type UsageMetricKey = (typeof USAGE_METRIC_KEYS)[WorkspaceUsageMetric];

export interface WorkspaceUsageSummary {
  workspaceId: string;
  plan: PlanDefinition;
  subscription: WorkspaceSubscription;
  metrics: Record<UsageMetricKey, WorkspaceUsageValue>;
}

export interface LimitCheckResult extends WorkspaceUsageValue {
  metric: WorkspaceUsageMetric;
  reason?: string;
}

function getMetricLimit(plan: PlanDefinition, metric: WorkspaceUsageMetric): number | null {
  switch (metric) {
    case 'repositories': return plan.limits.maxRepositories;
    case 'scans': return plan.limits.maxScansPerMonth;
    case 'draft_prs': return plan.limits.maxDraftPrsPerMonth;
    default: return plan.meteredUsageLimits?.[metric] ?? null;
  }
}

export async function getWorkspaceUsageSummary(
  workspaceId: string,
  db: DatabaseAdapter = getDatabase(),
): Promise<WorkspaceUsageSummary> {
  const now = new Date();
  const subscription = await getWorkspaceSubscription(workspaceId, db, now);
  const plan = getPlanDefinition(subscription.planId);
  const period = parseBillingPeriod(subscription.currentPeriodStart, subscription.currentPeriodEnd);
  const counts = await readUsageCounts(db, workspaceId, period);
  const canConsume = (subscription.status === 'active' || subscription.status === 'trialing')
    && isCurrentBillingPeriod(period, now);
  const metrics = Object.fromEntries(
    (Object.keys(USAGE_METRIC_KEYS) as WorkspaceUsageMetric[]).map((metric) => {
      const current = counts.get(metric) ?? 0;
      const limit = getMetricLimit(plan, metric);
      return [USAGE_METRIC_KEYS[metric], { current, limit, allowed: canConsume && (limit === null || current < limit) }];
    }),
  ) as WorkspaceUsageSummary['metrics'];

  return { workspaceId, plan, subscription, metrics };
}

export async function checkWorkspaceLimit(
  workspaceId: string,
  metric: WorkspaceUsageMetric,
  db: DatabaseAdapter = getDatabase(),
): Promise<LimitCheckResult> {
  if (!Object.hasOwn(USAGE_METRIC_KEYS, metric)) throw new Error('INVALID_USAGE_METRIC');
  const summary = await getWorkspaceUsageSummary(workspaceId, db);
  const { status } = summary.subscription;
  const target = summary.metrics[USAGE_METRIC_KEYS[metric]];

  if (status === 'canceled') {
    return {
      allowed: false, metric, limit: 0, current: 0,
      reason: 'SUBSCRIPTION_CANCELED: Workspace subscription is canceled.',
    };
  }

  if (status === 'past_due' || status === 'unpaid') {
    return {
      allowed: false, metric, limit: 0, current: 0,
      reason: 'PAYMENT_PAST_DUE: Payment processing failed for workspace subscription.',
    };
  }

  if (target.limit !== null && target.current >= target.limit) {
    return {
      ...target, metric,
      reason: `PLAN_LIMIT_EXCEEDED: Exceeded ${metric} limit of ${target.limit} for plan '${summary.plan.name}'.`,
    };
  }

  if (!target.allowed) {
    return {
      ...target, metric,
      reason: 'BILLING_POLICY_UNAVAILABLE: Workspace entitlements are unavailable until subscription state is reconciled.',
    };
  }

  return { ...target, metric };
}

export function recordWorkspaceUsage(
  workspaceId: string,
  metric: LegacyUsageMetric,
  resourceId?: string,
  db?: DatabaseAdapter,
): Promise<void>;
export function recordWorkspaceUsage(
  workspaceId: string,
  metric: WorkspaceUsageMetric,
  resourceId: string,
  db?: DatabaseAdapter,
): Promise<void>;
export async function recordWorkspaceUsage(
  workspaceId: string,
  metric: WorkspaceUsageMetric,
  resourceId?: string,
  db: DatabaseAdapter = getDatabase(),
): Promise<void> {
  validateUsageResource(metric, resourceId);
  const now = new Date();
  const subscription = await getWorkspaceSubscription(workspaceId, db, now);
  const period = parseBillingPeriod(subscription.currentPeriodStart, subscription.currentPeriodEnd);
  if (!period || !isCurrentBillingPeriod(period, now)) throw new Error('BILLING_PERIOD_UNAVAILABLE');
  await writeUsage(db, workspaceId, metric, period, now.toISOString(), resourceId);
}

export async function processBillingWebhookEvent(event: BillingWebhookEvent): Promise<{ success: boolean; duplicate: boolean }> {
  if (!event.id.trim() || !event.provider.trim() || !event.eventType.trim() || !event.rawPayload) {
    throw new Error('INVALID_BILLING_EVENT_IDENTITY');
  }
  const db = getDatabase();
  const payloadHash = crypto.createHash('sha256').update(event.rawPayload).digest('hex');
  const now = new Date().toISOString();
  return db.transaction(async (tx) => {
    // Insert first inside the same transaction as the subscription update. A
    // unique provider/hash conflict is the authoritative duplicate decision,
    // which remains safe when two deliveries arrive concurrently.
    const inserted = await tx.execute(`
      INSERT INTO billing_webhook_events (id, provider, event_type, payload_hash, processed_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT DO NOTHING
    `, [event.id, event.provider, event.eventType, payloadHash, now, now]);
    if (inserted.changes !== 1) {
      const existing = await tx.queryOne<{ provider: string; payload_hash: string }>(`
        SELECT provider, payload_hash FROM billing_webhook_events
        WHERE id = ? OR (provider = ? AND payload_hash = ?)
        LIMIT 1
      `, [event.id, event.provider, payloadHash]);
      if (existing?.provider === event.provider && existing.payload_hash === payloadHash) return { success: true, duplicate: true };
      throw new Error('BILLING_WEBHOOK_ID_CONFLICT');
    }

    if (event.customerId) {
      const sub = await tx.queryOne<{
        workspace_id: string;
        status: WorkspaceSubscription['status'];
        plan_id: string;
        current_period_start: string;
        current_period_end: string;
      }>(`
        SELECT workspace_id, status, plan_id, current_period_start, current_period_end
        FROM workspace_subscriptions WHERE customer_id = ?${tx.engine === 'postgres' ? ' FOR UPDATE' : ''}
      `, [event.customerId]);

      if (sub) {
        const decision = reconcileBillingEvent(event, {
          status: sub.status,
          planId: sub.plan_id,
          currentPeriodStart: sub.current_period_start,
          currentPeriodEnd: sub.current_period_end,
        });
        if (decision.action === 'apply') {
          await tx.execute(`
            UPDATE workspace_subscriptions
            SET status = ?,
                plan_id = COALESCE(?, plan_id),
                subscription_id = COALESCE(?, subscription_id),
                current_period_start = COALESCE(?, current_period_start),
                current_period_end = COALESCE(?, current_period_end),
                updated_at = ?
            WHERE workspace_id = ?
          `, [decision.status, decision.planId || null, decision.subscriptionId || null, decision.periodStart || null, decision.periodEnd || null, now, sub.workspace_id]);
        }
      }
    }

    return { success: true, duplicate: false };
  });
}

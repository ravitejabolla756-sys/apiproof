import { getDatabase } from '../db/index.js';
import type { DatabaseAdapter } from '../db/types.js';
import type { BillingSubscriptionStatus } from './provider.js';
import { getDefaultPeriod } from './usage-metrics.js';

export interface WorkspaceSubscription {
  workspaceId: string;
  planId: string;
  customerId: string | null;
  subscriptionId: string | null;
  status: BillingSubscriptionStatus;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  createdAt: string;
  updatedAt: string;
}

interface WorkspaceSubscriptionRow {
  workspace_id: string;
  plan_id: string;
  customer_id: string | null;
  subscription_id: string | null;
  status: BillingSubscriptionStatus;
  current_period_start: string;
  current_period_end: string;
  created_at: string;
  updated_at: string;
}

export async function getWorkspaceSubscription(
  workspaceId: string,
  db: DatabaseAdapter = getDatabase(),
  now = new Date(),
): Promise<WorkspaceSubscription> {
  const select = 'SELECT * FROM workspace_subscriptions WHERE workspace_id = ?';
  const month = getDefaultPeriod(now);
  let row = await db.queryOne<WorkspaceSubscriptionRow>(select, [workspaceId]);
  if (!row) {
    const timestamp = now.toISOString();
    await db.execute(`
      INSERT INTO workspace_subscriptions
        (workspace_id, plan_id, customer_id, subscription_id, status, current_period_start, current_period_end, created_at, updated_at)
      VALUES (?, 'free', NULL, NULL, 'active', ?, ?, ?, ?)
      ON CONFLICT (workspace_id) DO NOTHING
    `, [workspaceId, month.start, month.end, timestamp, timestamp]);

    row = await db.queryOne<WorkspaceSubscriptionRow>(select, [workspaceId]);
    if (!row) throw new Error('BILLING_SUBSCRIPTION_UNAVAILABLE');
  }

  const localFreePlan = row.plan_id === 'free' && !row.subscription_id && row.status === 'active';
  return {
    workspaceId: row.workspace_id,
    planId: row.plan_id,
    customerId: row.customer_id,
    subscriptionId: row.subscription_id,
    status: row.status,
    currentPeriodStart: localFreePlan ? month.start : row.current_period_start,
    currentPeriodEnd: localFreePlan ? month.end : row.current_period_end,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Persist a provider customer identity once, without replacing a concurrent value. */
export async function persistWorkspaceCustomerId(
  workspaceId: string,
  customerId: string,
  db: DatabaseAdapter = getDatabase(),
): Promise<void> {
  await db.execute(
    'UPDATE workspace_subscriptions SET customer_id = ?, updated_at = ? WHERE workspace_id = ? AND customer_id IS NULL',
    [customerId, new Date().toISOString(), workspaceId],
  );
}

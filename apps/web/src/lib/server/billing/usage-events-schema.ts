import type { DatabaseAdapter } from '../db/types.js';

const WORKSPACE_USAGE_EVENTS_TABLE = `
CREATE TABLE IF NOT EXISTS workspace_usage_events (
  id TEXT NOT NULL UNIQUE,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  metric TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  dedup_period TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, metric, dedup_period, idempotency_key)
)
`;

// Shared by keyed event inserts and existing readers of workspace_usage. An
// AFTER INSERT trigger only runs for a new event and commits with that event.
const ROLL_UP_EVENT = `
  INSERT INTO workspace_usage (id, workspace_id, metric, period_start, period_end, count, created_at, updated_at)
  VALUES (NEW.id, NEW.workspace_id, NEW.metric, NEW.period_start, NEW.period_end, 1, NEW.created_at, NEW.created_at)
  ON CONFLICT (workspace_id, metric, period_start) DO UPDATE SET
    count = workspace_usage.count + 1,
    period_end = excluded.period_end,
    updated_at = excluded.updated_at
`;

/** Run after the base workspace subscriptions and usage tables exist. */
export const SQLITE_WORKSPACE_USAGE_EVENTS_SCHEMA = `
${WORKSPACE_USAGE_EVENTS_TABLE};
CREATE TRIGGER IF NOT EXISTS apiproof_roll_up_workspace_usage_event
AFTER INSERT ON workspace_usage_events
FOR EACH ROW
BEGIN
  ${ROLL_UP_EVENT};
END;
`;

/** Register with the shared migrator after the base billing schema. */
export async function installWorkspaceUsageEventsSchema(db: DatabaseAdapter): Promise<void> {
  if (db.engine === 'sqlite') {
    await db.execute(SQLITE_WORKSPACE_USAGE_EVENTS_SCHEMA);
    return;
  }

  await db.execute(WORKSPACE_USAGE_EVENTS_TABLE);
  await db.execute('ALTER TABLE workspace_usage_events ENABLE ROW LEVEL SECURITY');
  await db.execute('ALTER TABLE workspace_usage_events FORCE ROW LEVEL SECURITY');
  await db.execute('REVOKE ALL ON TABLE workspace_usage_events FROM PUBLIC, anon, authenticated');
  // The owner must grant INSERT to the application role and apply a
  // workspace-scoped INSERT policy backed by the trusted membership bridge.
  await db.execute(`
    CREATE OR REPLACE FUNCTION public.apiproof_roll_up_workspace_usage_event()
    RETURNS trigger LANGUAGE plpgsql
    SET search_path = pg_catalog, public
    AS $$
    BEGIN
      ${ROLL_UP_EVENT};
      RETURN NEW;
    END;
    $$
  `);
  await db.execute(`
    CREATE OR REPLACE TRIGGER apiproof_roll_up_workspace_usage_event
    AFTER INSERT ON workspace_usage_events
    FOR EACH ROW EXECUTE FUNCTION public.apiproof_roll_up_workspace_usage_event()
  `);
}

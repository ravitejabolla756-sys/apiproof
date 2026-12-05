/** SQLite-only preview state. No row is a delivery job or a feed event. */
export const SQLITE_ORGANIZATION_NOTIFICATION_SCHEMA = `
CREATE TABLE IF NOT EXISTS organization_notification_preview_records (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  decisions_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_org_notification_preview_history
  ON organization_notification_preview_records(workspace_id, actor_user_id, created_at, id);
CREATE INDEX IF NOT EXISTS idx_org_notification_preview_repository
  ON organization_notification_preview_records(repository_id);

CREATE TABLE IF NOT EXISTS organization_notification_preview_policies (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('in_app', 'email', 'slack')),
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  minimum_severity TEXT CHECK (minimum_severity IN ('low', 'medium', 'high', 'critical')),
  provider_id TEXT,
  repository_id TEXT,
  PRIMARY KEY (workspace_id, channel)
);
`;

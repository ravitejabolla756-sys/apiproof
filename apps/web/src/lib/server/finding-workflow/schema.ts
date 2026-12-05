/**
 * Proposed SQLite schema. The integration owner installs this explicitly;
 * importing this module never creates tables or registers a migration.
 */
export const SQLITE_FINDING_WORKFLOW_SCHEMA = `
CREATE TABLE IF NOT EXISTS finding_workflow_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
  finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision > 0),
  evidence_version TEXT NOT NULL,
  scan_id TEXT NOT NULL,
  source_digest TEXT,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action TEXT NOT NULL CHECK (action IN ('assign', 'transition', 'comment', 'suppress', 'clear_suppression')),
  reason TEXT NOT NULL,
  previous_json TEXT NOT NULL,
  next_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, repository_id, finding_id, revision)
);
`;

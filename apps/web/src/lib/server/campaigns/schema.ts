/** Local SQLite campaign schema. PostgreSQL stays gated pending migration and RLS review. */
export const SQLITE_CAMPAIGN_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_campaigns (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  change_id TEXT NOT NULL,
  title TEXT NOT NULL,
  source_url TEXT NOT NULL,
  source_type TEXT NOT NULL,
  reviewed_at TEXT NOT NULL,
  review_status TEXT NOT NULL CHECK (review_status IN ('reviewed', 'verified')),
  change_digest TEXT NOT NULL,
  severity TEXT NOT NULL CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  deadline TEXT,
  owner_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  status TEXT NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'IN_PROGRESS', 'PARTIALLY_RESOLVED', 'BLOCKED', 'COMPLETED', 'CANCELED')),
  version INTEGER NOT NULL CHECK (version >= 1),
  retry_count INTEGER NOT NULL DEFAULT 0 CHECK (retry_count >= 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT,
  PRIMARY KEY (workspace_id, id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_campaign_page ON workspace_campaigns(workspace_id, created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS workspace_campaign_repositories (
  workspace_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  scan_id TEXT NOT NULL,
  baseline_sha TEXT NOT NULL,
  baseline_completed_at TEXT NOT NULL,
  migration_eligible INTEGER NOT NULL CHECK (migration_eligible IN (0, 1)),
  PRIMARY KEY (workspace_id, campaign_id, repository_id),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES workspace_campaigns(workspace_id, id) ON DELETE CASCADE
);

-- Stable selection evidence survives repository/finding deletion. Read paths
-- recheck current repository access before returning any target evidence.
CREATE TABLE IF NOT EXISTS workspace_campaign_findings (
  workspace_id TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  repository_id TEXT NOT NULL,
  finding_id TEXT NOT NULL,
  PRIMARY KEY (workspace_id, campaign_id, repository_id, finding_id),
  FOREIGN KEY (workspace_id, campaign_id, repository_id)
    REFERENCES workspace_campaign_repositories(workspace_id, campaign_id, repository_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS workspace_campaign_operations (
  workspace_id TEXT NOT NULL,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  campaign_id TEXT NOT NULL,
  applied_version INTEGER NOT NULL CHECK (applied_version >= 1),
  created_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, actor_user_id, idempotency_key),
  FOREIGN KEY (workspace_id, campaign_id) REFERENCES workspace_campaigns(workspace_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_workspace_campaign_operations_campaign
  ON workspace_campaign_operations(workspace_id, campaign_id);
CREATE INDEX IF NOT EXISTS idx_campaign_scan_latest ON scans(repository_id, status, completed_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_campaign_finding_evidence ON findings(scan_id, repository_id, provider, change_id, id);
CREATE INDEX IF NOT EXISTS idx_campaign_migration_plan
  ON migrations(finding_id, repository_id, baseline_sha, created_at DESC, id DESC);
`;

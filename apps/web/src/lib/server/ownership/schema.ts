/** Local ownership evidence. PostgreSQL remains gated pending approved schema/RLS migration. */
export const SQLITE_REPOSITORY_OWNERSHIP_SCHEMA = `
CREATE TABLE IF NOT EXISTS workspace_repository_owners (
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE CASCADE,
  owner_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source TEXT NOT NULL CHECK (source IN ('manual', 'codeowners')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (workspace_id, repository_id, owner_user_id)
);
CREATE INDEX IF NOT EXISTS idx_workspace_repository_owners_repository
  ON workspace_repository_owners(workspace_id, repository_id, updated_at DESC);
`;

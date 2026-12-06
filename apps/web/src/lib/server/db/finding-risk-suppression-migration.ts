import type { DatabaseAdapter, Migration } from './types.js';

/**
 * Durable, tenant-owned risk and triage records. The tables intentionally keep
 * risk assessments immutable and record suppression changes as append-only
 * events so later review can distinguish prioritization from lifecycle state.
 */
export const SQLITE_FINDING_RISK_SUPPRESSION_SCHEMA = `
CREATE TABLE IF NOT EXISTS finding_risk_assessments (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
  finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE RESTRICT,
  scan_id TEXT REFERENCES scans(id) ON DELETE SET NULL,
  policy_version TEXT NOT NULL,
  score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
  band TEXT NOT NULL CHECK (band IN ('low', 'medium', 'high', 'critical')),
  factors_json TEXT NOT NULL,
  source_digest TEXT,
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS finding_suppressions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
  finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE RESTRICT,
  reason TEXT NOT NULL,
  created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  expires_at TEXT,
  revoked_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
  revoked_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
  idempotency_key TEXT NOT NULL,
  UNIQUE (workspace_id, idempotency_key)
);

CREATE TABLE IF NOT EXISTS finding_triage_events (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
  repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
  finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE RESTRICT,
  suppression_id TEXT REFERENCES finding_suppressions(id) ON DELETE RESTRICT,
  actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK (event_type IN ('suppressed', 'unsuppressed')),
  finding_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (workspace_id, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_finding_risk_assessments_finding
  ON finding_risk_assessments(workspace_id, finding_id, created_at);
CREATE INDEX IF NOT EXISTS idx_finding_suppressions_finding
  ON finding_suppressions(workspace_id, finding_id, status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_finding_suppressions_active
  ON finding_suppressions(workspace_id, finding_id)
  WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_finding_triage_events_finding
  ON finding_triage_events(workspace_id, finding_id, created_at);
`;

export const findingRiskSuppressionMigrations: Migration[] = [{
  id: '028',
  name: 'finding_risk_and_suppression_storage',
  async up(db: DatabaseAdapter): Promise<void> {
    await db.execute(`
      CREATE TABLE IF NOT EXISTS finding_risk_assessments (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
        repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
        finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE RESTRICT,
        scan_id TEXT REFERENCES scans(id) ON DELETE SET NULL,
        policy_version TEXT NOT NULL,
        score INTEGER NOT NULL CHECK (score BETWEEN 0 AND 100),
        band TEXT NOT NULL CHECK (band IN ('low', 'medium', 'high', 'critical')),
        factors_json TEXT NOT NULL,
        source_digest TEXT,
        idempotency_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (workspace_id, idempotency_key)
      )
    `);
    await db.execute(`
      CREATE TABLE IF NOT EXISTS finding_suppressions (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
        repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
        finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE RESTRICT,
        reason TEXT NOT NULL,
        created_by TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        revoked_by TEXT REFERENCES users(id) ON DELETE RESTRICT,
        revoked_at TEXT,
        status TEXT NOT NULL CHECK (status IN ('active', 'revoked')),
        idempotency_key TEXT NOT NULL,
        UNIQUE (workspace_id, idempotency_key)
      )
    `);
    await db.execute(`
      CREATE TABLE IF NOT EXISTS finding_triage_events (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE RESTRICT,
        repository_id TEXT NOT NULL REFERENCES repositories(id) ON DELETE RESTRICT,
        finding_id TEXT NOT NULL REFERENCES findings(id) ON DELETE RESTRICT,
        suppression_id TEXT REFERENCES finding_suppressions(id) ON DELETE RESTRICT,
        actor_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
        event_type TEXT NOT NULL CHECK (event_type IN ('suppressed', 'unsuppressed')),
        finding_status TEXT NOT NULL,
        reason TEXT NOT NULL,
        evidence_json TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (workspace_id, idempotency_key)
      )
    `);
    await db.execute('CREATE INDEX IF NOT EXISTS idx_finding_risk_assessments_finding ON finding_risk_assessments(workspace_id, finding_id, created_at)');
    await db.execute('CREATE INDEX IF NOT EXISTS idx_finding_suppressions_finding ON finding_suppressions(workspace_id, finding_id, status, expires_at)');
    await db.execute("CREATE UNIQUE INDEX IF NOT EXISTS idx_finding_suppressions_active ON finding_suppressions(workspace_id, finding_id) WHERE status = 'active'");
    await db.execute('CREATE INDEX IF NOT EXISTS idx_finding_triage_events_finding ON finding_triage_events(workspace_id, finding_id, created_at)');
    if (db.engine === 'postgres') {
      await db.execute('ALTER TABLE finding_risk_assessments ENABLE ROW LEVEL SECURITY');
      await db.execute('ALTER TABLE finding_suppressions ENABLE ROW LEVEL SECURITY');
      await db.execute('ALTER TABLE finding_triage_events ENABLE ROW LEVEL SECURITY');
      // PUBLIC always exists; provider-specific roles may not exist on plain PostgreSQL.
      await db.execute('REVOKE ALL ON TABLE finding_risk_assessments, finding_suppressions, finding_triage_events FROM PUBLIC');
      const anonRole = await db.queryOne<{ rolname: string }>('SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ?', ['anon']);
      if (anonRole) {
        await db.execute('REVOKE ALL ON TABLE finding_risk_assessments, finding_suppressions, finding_triage_events FROM anon');
      }
      const authenticatedRole = await db.queryOne<{ rolname: string }>('SELECT rolname FROM pg_catalog.pg_roles WHERE rolname = ?', ['authenticated']);
      if (authenticatedRole) {
        await db.execute('REVOKE ALL ON TABLE finding_risk_assessments, finding_suppressions, finding_triage_events FROM authenticated');
      }
    }
  },
}];

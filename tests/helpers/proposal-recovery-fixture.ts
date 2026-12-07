import type { DatabaseSync } from 'node:sqlite';
import { getDatabase } from '../../apps/web/src/lib/server/db/index.js';
import { createUser } from '../../apps/web/src/lib/server/auth.js';
import { getDefaultWorkspaceForUser } from '../../apps/web/src/lib/server/workspace-service.js';
import { runRepositoryScan } from '../../apps/web/src/lib/server/scan-service.js';
import { generateMigrationForFinding } from '../../apps/web/src/lib/server/planning-service.js';
import { grantTestProposalEntitlement } from '../helpers.js';

export async function createProposalRecoveryFixture(db: DatabaseSync) {
  const user = createUser('recovery_tester@example.com', 'Pass12345!', 'Recovery Tester');
  await getDatabase().execute('UPDATE users SET email_verified_at = ? WHERE id = ?', [new Date().toISOString(), user.id]);
  const ws = await getDefaultWorkspaceForUser(user.id);
  await grantTestProposalEntitlement(ws.id);
  const repoId = 'repo_recovery_fixture';

  db.prepare("UPDATE repositories SET lifecycle = 'historical', origin = 'seeded_fixture' WHERE id = 'repo_apiproof_fixture'").run();

  db.prepare(`
    INSERT INTO repositories (id, workspace_id, user_id, owner, name, full_name, github_repository_id, default_branch, status, created_at)
    VALUES (?, ?, ?, 'ravitejabolla756-sys', 'apiproof-github-fixture', 'ravitejabolla756-sys/apiproof-github-fixture', '1363070568', 'main', 'connected', ?)
  `).run(repoId, ws.id, user.id, new Date().toISOString());
  db.prepare("UPDATE repositories SET lifecycle = 'active', origin = 'connected' WHERE id = ?").run(repoId);

  const scan = await runRepositoryScan(repoId, user.id);
  const finding = db.prepare('SELECT id FROM findings WHERE repository_id = ? LIMIT 1').get(repoId) as { id: string };
  const migration = await generateMigrationForFinding(finding.id, user.id);

  return { user, ws, repoId, migration, baselineSha: scan.sha };
}

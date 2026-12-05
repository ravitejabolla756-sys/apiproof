import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { listRepositoryOwners, replaceRepositoryOwners } from '../apps/web/src/lib/server/ownership/service.js';

const TEST_DB_PATH = path.resolve('.tmp/test-phase5-ownership.db');

describe('Phase 5 repository ownership boundary', () => {
  beforeEach(() => {
    process.env.APIPROOF_SKIP_DEFAULT_SEED = 'true';
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    const db = initDatabase(TEST_DB_PATH);
    const now = new Date().toISOString();
    db.exec(`
      INSERT INTO users (id, email, password_hash, name, created_at) VALUES
        ('usr_ownership_owner', 'ownership-owner@example.test', 'hash', 'Ownership Owner', '${now}'),
        ('usr_ownership_member', 'ownership-member@example.test', 'hash', 'Ownership Member', '${now}');
      INSERT INTO workspaces (id, name, slug, created_at, updated_at) VALUES ('ws_ownership', 'Ownership', 'ownership', '${now}', '${now}');
      INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES
        ('wsm_ownership_owner', 'ws_ownership', 'usr_ownership_owner', 'owner', '${now}'),
        ('wsm_ownership_member', 'ws_ownership', 'usr_ownership_member', 'member', '${now}');
      INSERT INTO repositories (id, workspace_id, owner, name, full_name, github_repository_id, default_branch, status, lifecycle, created_at)
        VALUES ('repo_ownership', 'ws_ownership', 'synthetic', 'ownership', 'synthetic/ownership', 'gh_ownership', 'main', 'active', 'active', '${now}');
    `);
  });

  afterEach(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    delete process.env.APIPROOF_SKIP_DEFAULT_SEED;
  });

  it('persists owner assignments and permits tenant members to read them', async () => {
    await expect(replaceRepositoryOwners('repo_ownership', ['usr_ownership_member'], { workspaceId: 'ws_ownership', actorUserId: 'usr_ownership_owner' })).resolves.toMatchObject([{ userId: 'usr_ownership_member', source: 'manual' }]);
    await expect(listRepositoryOwners('repo_ownership', { workspaceId: 'ws_ownership', actorUserId: 'usr_ownership_member' })).resolves.toMatchObject([{ userId: 'usr_ownership_member' }]);
  });

  it('requires workspace settings authority for writes and validates membership', async () => {
    await expect(replaceRepositoryOwners('repo_ownership', ['usr_ownership_owner'], { workspaceId: 'ws_ownership', actorUserId: 'usr_ownership_member' })).rejects.toThrow('OWNERSHIP_FORBIDDEN');
    await expect(replaceRepositoryOwners('repo_ownership', ['usr_missing'], { workspaceId: 'ws_ownership', actorUserId: 'usr_ownership_owner' })).rejects.toThrow('OWNERSHIP_MEMBER_REQUIRED');
  });

  it('fails closed for a repository outside the actor workspace', async () => {
    await expect(listRepositoryOwners('repo_missing', { workspaceId: 'ws_ownership', actorUserId: 'usr_ownership_owner' })).rejects.toThrow('OWNERSHIP_NOT_FOUND');
    expect(await getDatabase().queryOne('SELECT COUNT(*) AS count FROM workspace_repository_owners')).toMatchObject({ count: 0 });
  });
});

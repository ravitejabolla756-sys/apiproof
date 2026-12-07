import crypto from 'node:crypto';
import { getDatabase } from '../../apps/web/src/lib/server/db/index.js';
import { createUserWithSession } from '../../apps/web/src/lib/server/auth.js';
import { getDefaultWorkspaceForUser } from '../../apps/web/src/lib/server/workspace-service.js';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

export function randomId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(6).toString('hex')}`;
}

export async function createWorkspaceWithInstallation(
  email: string,
  installationId: string,
  status: 'active' | 'suspended' | 'deleted' = 'active'
): Promise<{ userId: string; workspaceId: string }> {
  const db = getDatabase();
  const { user } = await createUserWithSession(email, 'Pass1234!', 'Test User');
  const ws = await getDefaultWorkspaceForUser(user.id);
  const installationDbId = randomId('gi');
  const numericInstallationId = /^\d+$/.test(installationId)
    ? installationId
    : String(1_000_000 + crypto.createHash('sha256').update(installationId).digest().readUInt32BE(0) % 9_000_000);
  const now = new Date().toISOString();

  await db.execute(`
    INSERT INTO github_installations (id, workspace_id, installation_id, account_login, account_type, status, created_at, updated_at)
    VALUES (?, ?, ?, 'test-org', 'Organization', ?, ?, ?)
  `, [installationDbId, ws.id, numericInstallationId, status, now, now]);

  return { userId: user.id, workspaceId: ws.id };
}

export async function createRepository(workspaceId: string, userId: string, suffix = ''): Promise<string> {
  const db = getDatabase();
  const repoId = randomId('repo');
  const now = new Date().toISOString();
  const repoName = `test-repo${suffix}`;
  const githubRepositoryId = crypto.randomInt(1_000_000, 9_999_999_999).toString();

  await db.execute(`
    INSERT INTO repositories (id, workspace_id, user_id, owner, name, full_name, github_repository_id, default_branch, status, created_at)
    VALUES (?, ?, ?, 'test-org', ?, ?, ?, 'main', 'connected', ?)
  `, [repoId, workspaceId, userId, repoName, `test-org/${repoName}`, githubRepositoryId, now]);

  return repoId;
}

export async function createScanRequest(
  workspaceId: string,
  repositoryId: string,
  commitSha?: string,
  status = 'pending'
): Promise<string> {
  const db = getDatabase();
  const reqId = randomId('gsrq');
  const sha = commitSha ?? crypto.randomBytes(20).toString('hex');
  const now = new Date().toISOString();

  await db.execute(`
    INSERT INTO github_scan_requests (id, workspace_id, repository_id, commit_sha, ref, status, created_at)
    VALUES (?, ?, ?, ?, 'refs/heads/main', ?, ?)
  `, [reqId, workspaceId, repositoryId, sha, status, now]);

  return reqId;
}

export function makeEmptyFilesResult(sha = 'abc000'): { files: Map<string, string>; headSha: string; defaultBranch: string } {
  return {
    files: new Map([['package.json', JSON.stringify({ name: 'test-repo', dependencies: {} })]]),
    headSha: sha,
    defaultBranch: 'main',
  };
}

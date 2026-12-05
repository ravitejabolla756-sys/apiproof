import type { DatabaseAdapter } from '../db/types.js';
import { getDatabase } from '../db/index.js';
import { withPostgresTenantContext, PostgresTenantContextError } from '../db/postgres-tenant-context.js';
import { validateSafeId } from '../validation.js';
import { workspaceRoleCan } from '../workspace-policy.js';

export interface RepositoryOwnershipActor { workspaceId: string; actorUserId: string; sessionId?: string }
export interface RepositoryOwner { userId: string; name: string; email: string; source: 'manual' | 'codeowners'; updatedAt: string }

function assertIds(actor: RepositoryOwnershipActor, repositoryId: string): void {
  if (![actor.workspaceId, actor.actorUserId, repositoryId].every((value) => validateSafeId(value).valid)) throw new Error('OWNERSHIP_INVALID_REQUEST');
}

async function withOwnershipAccess<T>(repositoryId: string, actor: RepositoryOwnershipActor, write: boolean, operation: (tx: DatabaseAdapter) => Promise<T>, db: DatabaseAdapter): Promise<T> {
  assertIds(actor, repositoryId);
  if (db.engine !== 'sqlite') throw new Error('OWNERSHIP_UNAVAILABLE');
  try {
    return await withPostgresTenantContext(db, actor.actorUserId, actor.workspaceId, async (tx) => {
      const member = await tx.queryOne<{ role: string }>('SELECT role FROM workspace_members WHERE workspace_id = ? AND user_id = ?', [actor.workspaceId, actor.actorUserId]);
      const capability = write ? 'workspace:manage_settings' : 'repository:read';
      if (!member || !workspaceRoleCan(member.role, capability)) throw new Error('OWNERSHIP_FORBIDDEN');
      const repository = await tx.queryOne<{ id: string }>("SELECT id FROM repositories WHERE id = ? AND workspace_id = ? AND lifecycle = 'active'", [repositoryId, actor.workspaceId]);
      if (!repository) throw new Error('OWNERSHIP_NOT_FOUND');
      return operation(tx);
    }, actor.sessionId);
  } catch (error) {
    if (error instanceof PostgresTenantContextError) throw new Error('OWNERSHIP_NOT_FOUND', { cause: error });
    throw error;
  }
}

async function readOwners(repositoryId: string, actor: RepositoryOwnershipActor, tx: DatabaseAdapter): Promise<RepositoryOwner[]> {
  const rows = await tx.query<{ user_id: string; name: string; email: string; source: 'manual' | 'codeowners'; updated_at: string }>(`
    SELECT o.owner_user_id AS user_id, u.name, u.email, o.source, o.updated_at
    FROM workspace_repository_owners o JOIN users u ON u.id = o.owner_user_id
    WHERE o.workspace_id = ? AND o.repository_id = ?
    ORDER BY u.name, u.id LIMIT 16
  `, [actor.workspaceId, repositoryId]);
  return rows.map((row) => ({ userId: row.user_id, name: row.name, email: row.email, source: row.source, updatedAt: row.updated_at }));
}

export function listRepositoryOwners(repositoryId: string, actor: RepositoryOwnershipActor, db: DatabaseAdapter = getDatabase()): Promise<RepositoryOwner[]> {
  return withOwnershipAccess(repositoryId, actor, false, (tx) => readOwners(repositoryId, actor, tx), db);
}

export async function replaceRepositoryOwners(repositoryId: string, ownerUserIds: string[], actor: RepositoryOwnershipActor, db: DatabaseAdapter = getDatabase()): Promise<RepositoryOwner[]> {
  if (!Array.isArray(ownerUserIds) || ownerUserIds.length > 16 || new Set(ownerUserIds).size !== ownerUserIds.length || ownerUserIds.some((value) => !validateSafeId(value).valid)) throw new Error('OWNERSHIP_INVALID_REQUEST');
  return withOwnershipAccess(repositoryId, actor, true, async (tx) => {
    if (ownerUserIds.length > 0) {
      const placeholders = ownerUserIds.map(() => '?').join(', ');
      const members = await tx.query<{ id: string }>(`SELECT user_id AS id FROM workspace_members WHERE workspace_id = ? AND user_id IN (${placeholders})`, [actor.workspaceId, ...ownerUserIds]);
      if (members.length !== ownerUserIds.length) throw new Error('OWNERSHIP_MEMBER_REQUIRED');
    }
    const now = new Date().toISOString();
    await tx.execute('DELETE FROM workspace_repository_owners WHERE workspace_id = ? AND repository_id = ?', [actor.workspaceId, repositoryId]);
    for (const ownerUserId of ownerUserIds) await tx.execute('INSERT INTO workspace_repository_owners (workspace_id, repository_id, owner_user_id, source, created_at, updated_at) VALUES (?, ?, ?, \'manual\', ?, ?)', [actor.workspaceId, repositoryId, ownerUserId, now, now]);
    return readOwners(repositoryId, actor, tx);
  }, db);
}

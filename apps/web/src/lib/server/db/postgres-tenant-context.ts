import type { DatabaseAdapter } from './types.js';

export class PostgresTenantContextError extends Error {
  constructor(public readonly code: 'TENANT_CONTEXT_INVALID' | 'TENANT_SESSION_REQUIRED' | 'TENANT_MEMBERSHIP_REQUIRED') {
    super(code);
    this.name = 'PostgresTenantContextError';
  }
}

/**
 * Runs a protected operation with a transaction-local PostgreSQL tenant context.
 *
 * The user and workspace identifiers must come from server-side authentication
 * and workspace authorization. PostgreSQL custom settings are defense in depth;
 * they are not an independent identity provider for an application role.
 */
export async function withPostgresTenantContext<T>(
  db: DatabaseAdapter,
  userId: string,
  workspaceId: string,
  operation: (tx: DatabaseAdapter) => Promise<T>,
  sessionId?: string,
): Promise<T> {
  if (!userId.trim() || !workspaceId.trim()) {
    throw new PostgresTenantContextError('TENANT_CONTEXT_INVALID');
  }

  return db.transaction(async (tx) => {
    if (tx.engine !== 'postgres') {
      const membership = await tx.queryOne<{ role: string }>(
        `SELECT role
         FROM workspace_members
         WHERE workspace_id = ? AND user_id = ?`,
        [workspaceId, userId],
      );
      if (!membership) throw new PostgresTenantContextError('TENANT_MEMBERSHIP_REQUIRED');

      if (sessionId?.trim()) {
        const session = await tx.queryOne<{ user_id: string; expires_at: string }>(
          'SELECT user_id, expires_at FROM sessions WHERE id = ?',
          [sessionId],
        );
        const expiresAt = session ? Date.parse(String(session.expires_at)) : Number.NaN;
        if (!session || session.user_id !== userId || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
          throw new PostgresTenantContextError('TENANT_MEMBERSHIP_REQUIRED');
        }
      }

      return operation(tx);
    }

    const bridge = await tx.queryOne<{ available: boolean }>(
      `SELECT to_regprocedure('apiproof_security.has_explicit_membership(text,text)') IS NOT NULL AS available`,
    );
    const sessionBridge = await tx.queryOne<{ available: boolean }>(
      `SELECT to_regprocedure('apiproof_security.has_session_membership(text,text,text)') IS NOT NULL AS available`,
    );
    if (sessionBridge?.available) {
      if (!sessionId?.trim()) throw new PostgresTenantContextError('TENANT_SESSION_REQUIRED');
      const membership = await tx.queryOne<{ allowed: boolean }>(
        `SELECT apiproof_security.has_session_membership(?, ?, ?) AS allowed`,
        [sessionId, userId, workspaceId],
      );
      if (!membership?.allowed) throw new PostgresTenantContextError('TENANT_MEMBERSHIP_REQUIRED');
    } else if (bridge?.available) {
      const membership = await tx.queryOne<{ allowed: boolean }>(
        `SELECT apiproof_security.has_explicit_membership(?, ?) AS allowed`,
        [userId, workspaceId],
      );
      if (!membership?.allowed) throw new PostgresTenantContextError('TENANT_MEMBERSHIP_REQUIRED');
    } else {
      const membership = await tx.queryOne<{ role: string }>(
        `SELECT role
         FROM workspace_members
         WHERE workspace_id = ? AND user_id = ?
         FOR SHARE`,
        [workspaceId, userId],
      );
      if (!membership) throw new PostgresTenantContextError('TENANT_MEMBERSHIP_REQUIRED');
    }

    await tx.execute(
      `SELECT set_config('app.user_id', ?, true),
              set_config('app.workspace_id', ?, true),
              set_config('app.session_id', ?, true)`,
      [userId, workspaceId, sessionId ?? ''],
    );

    return operation(tx);
  });
}

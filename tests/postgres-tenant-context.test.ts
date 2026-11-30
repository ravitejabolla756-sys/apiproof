import { describe, expect, it, vi } from 'vitest';
import { withPostgresTenantContext, PostgresTenantContextError } from '../apps/web/src/lib/server/db/postgres-tenant-context.js';
import type { DatabaseAdapter } from '../apps/web/src/lib/server/db/types.js';

function adapter(
  engine: 'postgres' | 'sqlite',
  membership: { role: string } | undefined,
  session: { user_id: string; expires_at: string } | undefined = { user_id: 'usr-a', expires_at: new Date(Date.now() + 60_000).toISOString() },
): DatabaseAdapter {
  const db = {
    engine,
    query: vi.fn(async () => []),
    queryOne: vi.fn(async (sql: string) => sql.includes('FROM sessions') ? session : membership),
    execute: vi.fn(async () => ({ changes: 0 })),
    transaction: vi.fn(),
    close: vi.fn(async () => undefined),
  } as unknown as DatabaseAdapter;
  const transact = async <T>(fn: (tx: DatabaseAdapter) => Promise<T>): Promise<T> => fn(db);
  db.transaction = vi.fn(transact) as unknown as DatabaseAdapter['transaction'];
  return db;
}

describe('PostgreSQL tenant context boundary', () => {
  it('rejects empty server-side identity before opening a transaction', async () => {
    const db = adapter('postgres', { role: 'owner' });
    await expect(withPostgresTenantContext(db, '', 'ws-a', async () => true))
      .rejects.toMatchObject({ code: 'TENANT_CONTEXT_INVALID' });
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('requires current membership inside the transaction', async () => {
    const db = adapter('postgres', undefined);
    await expect(withPostgresTenantContext(db, 'usr-a', 'ws-a', async () => true))
      .rejects.toBeInstanceOf(PostgresTenantContextError);
  });

  it('sets transaction-local context only after membership succeeds', async () => {
    const db = adapter('postgres', { role: 'member' });
    const operation = vi.fn(async () => 'ok');
    await expect(withPostgresTenantContext(db, 'usr-a', 'ws-a', operation)).resolves.toBe('ok');
    expect(operation).toHaveBeenCalledOnce();
  });

  it('fails closed for a SQLite workspace without current membership', async () => {
    const db = adapter('sqlite', undefined);
    await expect(withPostgresTenantContext(db, 'usr-a', 'ws-a', async () => 'ok'))
      .rejects.toMatchObject({ code: 'TENANT_MEMBERSHIP_REQUIRED' });
  });

  it('enforces SQLite membership and session expiry before protected access', async () => {
    const db = adapter('sqlite', { role: 'member' });
    await expect(withPostgresTenantContext(db, 'usr-a', 'ws-a', async () => 'ok', 'ses-a')).resolves.toBe('ok');

    const expired = adapter('sqlite', { role: 'member' }, { user_id: 'usr-a', expires_at: new Date(Date.now() - 60_000).toISOString() });
    await expect(withPostgresTenantContext(expired, 'usr-a', 'ws-a', async () => 'ok', 'ses-expired'))
      .rejects.toMatchObject({ code: 'TENANT_MEMBERSHIP_REQUIRED' });
  });
});

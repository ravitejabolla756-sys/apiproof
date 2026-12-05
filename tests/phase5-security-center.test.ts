import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { closeDatabase, getDatabase, initDatabase } from '../apps/web/src/lib/server/db/index.js';
import { createSession } from '../apps/web/src/lib/server/auth.js';
import { GET as securityGet } from '../apps/web/src/app/api/workspace/security/route.js';

const TEST_DB_PATH = path.resolve('.tmp/test-phase5-security-center.db');

describe('Phase 5 security-center route filters', () => {
  beforeEach(() => {
    process.env.APIPROOF_SKIP_DEFAULT_SEED = 'true';
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    const db = initDatabase(TEST_DB_PATH);
    const now = new Date().toISOString();
    db.exec(`
      INSERT INTO users (id, email, password_hash, name, created_at) VALUES ('usr_security_center', 'security-center@example.test', 'hash', 'Security Center', '${now}');
      INSERT INTO workspaces (id, name, slug, created_at, updated_at) VALUES ('ws_security_center', 'Security Center', 'security-center', '${now}', '${now}');
      INSERT INTO workspace_members (id, workspace_id, user_id, role, created_at) VALUES ('wsm_security_center', 'ws_security_center', 'usr_security_center', 'owner', '${now}');
    `);
  });

  afterEach(() => {
    closeDatabase();
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    delete process.env.APIPROOF_SKIP_DEFAULT_SEED;
  });

  it('rejects unauthenticated security-center reads', async () => {
    const response = await securityGet(new Request('https://apiproof.test/api/workspace/security'));
    expect(response.status).toBe(401);
  });

  it('rejects duplicate filter parameters before querying audit evidence', async () => {
    const session = createSession('usr_security_center');
    const response = await securityGet(new Request('https://apiproof.test/api/workspace/security?action=auth.login&action=workspace.update', {
      headers: { cookie: `apiproof_session=${session.id}` },
    }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: 'INVALID_AUDIT_FILTER' });
  });

  it('passes a single action filter through the redacted audit boundary', async () => {
    const db = getDatabase();
    const now = new Date().toISOString();
    await db.execute(`INSERT INTO workspace_audit_events (id, workspace_id, actor_user_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, ['audit_auth', 'ws_security_center', 'usr_security_center', 'auth.login', 'session', 'ses_test', '{}', now]);
    await db.execute(`INSERT INTO workspace_audit_events (id, workspace_id, actor_user_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, ['audit_workspace', 'ws_security_center', 'usr_security_center', 'workspace.update', 'workspace', 'ws_security_center', '{}', now]);
    const session = createSession('usr_security_center');
    const response = await securityGet(new Request('https://apiproof.test/api/workspace/security?action=auth.login', {
      headers: { cookie: `apiproof_session=${session.id}` },
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ events: [{ action: 'auth.login' }], actionCounts: { 'auth.login': 1 }, targetTypeCounts: { session: 1 }, evidence: { redacted: true, scope: 'workspace', complete: true } });
  });

  it('surfaces notification policy audit events in security-center counts', async () => {
    const db = getDatabase();
    const now = new Date().toISOString();
    await db.execute(`INSERT INTO workspace_audit_events (id, workspace_id, actor_user_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, ['audit_notification', 'ws_security_center', 'usr_security_center', 'notification.policy_updated', 'workspace', 'ws_security_center', '{}', now]);
    const session = createSession('usr_security_center');
    const response = await securityGet(new Request('https://apiproof.test/api/workspace/security?action=notification.policy_updated', {
      headers: { cookie: `apiproof_session=${session.id}` },
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ events: [{ action: 'notification.policy_updated' }], actionCounts: { 'notification.policy_updated': 1 } });
  });

  it('supports bounded search over redacted action and target-type fields', async () => {
    const db = getDatabase();
    const now = new Date().toISOString();
    await db.execute(`INSERT INTO workspace_audit_events (id, workspace_id, actor_user_id, action, target_type, target_id, metadata_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, ['audit_search', 'ws_security_center', 'usr_security_center', 'notification.policy_updated', 'workspace', 'ws_security_center', '{}', now]);
    const session = createSession('usr_security_center');
    const response = await securityGet(new Request('https://apiproof.test/api/workspace/security?search=notification', {
      headers: { cookie: `apiproof_session=${session.id}` },
    }));
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ events: [{ action: 'notification.policy_updated' }], actionCounts: { 'notification.policy_updated': 1 } });
    await expect(securityGet(new Request('https://apiproof.test/api/workspace/security?search=%25', { headers: { cookie: `apiproof_session=${session.id}` } }))).resolves.toMatchObject({ status: 400 });
  });
});

import { describe, expect, it } from 'vitest';
import {
  authorizeDataExport,
  buildRepositoryDisconnectPlan,
  canProcessSourceExternally,
  DEFAULT_DATA_GOVERNANCE_POLICY,
  evaluateRetention,
  parseDataGovernancePolicy,
  redactGovernanceValue,
} from '../apps/web/src/lib/server/data-governance.js';

describe('enterprise data governance', () => {
  it('defaults to private scanning and blocks external source processing', () => {
    const policy = parseDataGovernancePolicy(undefined);
    expect(policy).toEqual(DEFAULT_DATA_GOVERNANCE_POLICY);
    expect(canProcessSourceExternally(policy, 'provider')).toBe(false);
    const approved = parseDataGovernancePolicy({ ...policy, privateScanning: false, externalProcessing: 'approved', approvedExternalProviders: ['provider'] });
    expect(canProcessSourceExternally(approved, 'provider')).toBe(true);
  });

  it('requires same-tenant scope and approved authority for workspace export', () => {
    expect(authorizeDataExport({ actorUserId: 'u1', subjectUserId: 'u2', actorRole: 'auditor', requestedWorkspaceId: 'ws1', subjectWorkspaceId: 'ws1' })).toBe(true);
    expect(authorizeDataExport({ actorUserId: 'u1', subjectUserId: 'u2', actorRole: 'developer', requestedWorkspaceId: 'ws1', subjectWorkspaceId: 'ws1' })).toBe(false);
    expect(authorizeDataExport({ actorUserId: 'u1', subjectUserId: 'u2', actorRole: 'auditor', requestedWorkspaceId: 'ws2', subjectWorkspaceId: 'ws1' })).toBe(false);
    expect(authorizeDataExport({ actorUserId: 'u2', subjectUserId: 'u2', actorRole: 'developer', requestedWorkspaceId: 'ws1', subjectWorkspaceId: 'ws1' })).toBe(true);
  });

  it('disconnects integrations without deleting evidence or allowing queued work to continue', () => {
    expect(buildRepositoryDisconnectPlan({ workspaceId: 'ws1', repositoryId: 'repo1' })).toMatchObject({ lifecycle: 'disconnected', cancelQueuedOperations: true, revokeIntegration: true, evidenceDisposition: 'retain' });
  });

  it('redacts secrets and source-like fields while bounding nested data', () => {
    expect(redactGovernanceValue({ token: 'secret', sourceSnippet: 'customer code', nested: { ok: true } })).toEqual({ token: '[REDACTED]', sourceSnippet: '[REDACTED]', nested: { ok: true } });
  });

  it('preserves legal holds and requires owner review before expiry deletion', () => {
    expect(evaluateRetention({ ageDays: 100, retentionDays: 30, legalHold: true })).toBe('retain_legal_hold');
    expect(evaluateRetention({ ageDays: 10, retentionDays: 30, legalHold: false })).toBe('retain_policy');
    expect(evaluateRetention({ ageDays: 30, retentionDays: 30, legalHold: false })).toBe('eligible_for_owner_review');
  });
});

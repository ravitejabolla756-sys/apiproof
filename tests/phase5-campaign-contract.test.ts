import { describe, expect, it } from 'vitest';
import { CampaignError, parseCampaignCreation, parseCampaignTransition } from '../apps/web/src/lib/server/campaigns/contract.js';
import { FINDING_WORKFLOW_BATCH_LIMIT } from '../apps/web/src/lib/server/finding-workflow/service.js';
import { parseFindingWorkflowChange } from '../apps/web/src/lib/server/finding-workflow/validation.js';
import { parseNotificationPolicies } from '../apps/web/src/lib/server/organization-notifications/policies.js';

describe('Phase 5 campaign contract', () => {
  it('normalizes repository selections deterministically and requires exact SHAs', () => {
    const parsed = parseCampaignCreation({
      providerId: 'github', changeId: 'api-change', repositories: [
        { repositoryId: 'repo_b', scanId: 'scan_b', sha: 'b'.repeat(40) },
        { repositoryId: 'repo_a', scanId: 'scan_a', sha: 'a'.repeat(40) },
      ],
    });
    expect(parsed.repositories.map((repository) => repository.repositoryId)).toEqual(['repo_a', 'repo_b']);
  });

  it('rejects duplicate repositories and malformed transitions', () => {
    expect(() => parseCampaignCreation({ providerId: 'github', changeId: 'change', repositories: [
      { repositoryId: 'repo_a', scanId: 'scan_a', sha: 'a'.repeat(40) },
      { repositoryId: 'repo_a', scanId: 'scan_b', sha: 'b'.repeat(40) },
    ] })).toThrowError(CampaignError);
    expect(() => parseCampaignTransition({ action: 'complete', expectedVersion: 0 })).toThrowError(CampaignError);
    expect(parseCampaignTransition({ action: 'assign_owner', expectedVersion: 2, ownerUserId: 'user_a' })).toEqual({
      action: 'assign_owner', expectedVersion: 2, ownerUserId: 'user_a',
    });
  });

  it('requires optimistic workflow versions and bounded suppression reasons', () => {
    const expectedVersion = 'a'.repeat(64);
    expect(parseFindingWorkflowChange({ action: 'suppress', expectedVersion, reason: 'Accepted risk after review', kind: 'risk_accepted', expiresAt: null })).toMatchObject({
      action: 'suppress', kind: 'risk_accepted', expectedVersion,
    });
    expect(() => parseFindingWorkflowChange({ action: 'suppress', expectedVersion, reason: 'short', kind: 'snoozed', expiresAt: null })).toThrow();
    expect(() => parseFindingWorkflowChange({ action: 'comment', expectedVersion, reason: 'valid comment', unexpected: true })).toThrow();
  });

  it('keeps bulk finding workflow operations bounded', () => {
    expect(FINDING_WORKFLOW_BATCH_LIMIT).toBe(20);
  });

  it('validates tenant notification policies without enabling delivery', () => {
    expect(parseNotificationPolicies([{ channel: 'email', enabled: true, minimumSeverity: 'high', providerId: 'github', repositoryId: null }])).toEqual([
      { channel: 'email', enabled: true, minimumSeverity: 'high', providerId: 'github', repositoryId: null },
    ]);
    expect(() => parseNotificationPolicies([{ channel: 'email', enabled: true }, { channel: 'email', enabled: false }])).toThrow();
    expect(() => parseNotificationPolicies(Array.from({ length: 4 }, (_, index) => ({ channel: ['in_app', 'email', 'slack', 'other'][index], enabled: true })))).toThrow();
  });
});

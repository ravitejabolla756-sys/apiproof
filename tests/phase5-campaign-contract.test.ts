import { describe, expect, it } from 'vitest';
import { CampaignError, parseCampaignCreation, parseCampaignTransition } from '../apps/web/src/lib/server/campaigns/contract.js';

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
});

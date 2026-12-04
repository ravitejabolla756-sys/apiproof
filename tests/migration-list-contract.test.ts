import { describe, expect, it } from 'vitest';
import { parseMigrationListResponse } from '../apps/web/src/lib/migration-list-contract.js';

const item = {
  id: 'mig-1', finding_id: 'f-1', repository_id: 'repo-1', plan_id: 'plan-1', status: 'verification_unavailable',
  patch_diff: 'diff --git a/src/a.ts b/src/a.ts', patch_digest: 'a'.repeat(64), created_at: '2026-12-04T00:00:00.000Z',
  finding_title: 'Deprecated API', symbol: 'client.call', file_path: 'src/a.ts', line_number: 4,
  change_id: 'change-1', repo_name: 'repo', repo_full_name: 'owner/repo', pr_number: null,
  pr_url: null, branch_name: null, lifecycle_state: 'Verification Incomplete', pr_state: null,
  execution_verified: false, analysis_completeness: 'INCOMPLETE', analysis_limitations: ['ANALYZER_COVERAGE_INCOMPLETE'],
};

describe('migration list contract', () => {
  it('accepts and preserves explicit incomplete analysis evidence', () => {
    const result = parseMigrationListResponse({ migrations: [item] });
    expect(result?.[0]).toMatchObject({
      lifecycle_state: 'Verification Incomplete',
      analysis_completeness: 'INCOMPLETE',
      analysis_limitations: ['ANALYZER_COVERAGE_INCOMPLETE'],
      execution_verified: false,
    });
  });

  it('accepts the existing unavailable state for older response payloads', () => {
    const result = parseMigrationListResponse({ migrations: [{ ...item, lifecycle_state: 'Verification Unavailable', analysis_completeness: undefined, analysis_limitations: undefined }] });
    expect(result?.[0]?.lifecycle_state).toBe('Verification Unavailable');
    expect(result?.[0]?.analysis_completeness).toBeNull();
  });

  it('rejects malformed completeness and unbounded limitation arrays', () => {
    expect(parseMigrationListResponse({ migrations: [{ ...item, analysis_completeness: 'MAYBE' }] })).toBeUndefined();
    expect(parseMigrationListResponse({ migrations: [{ ...item, analysis_limitations: Array(33).fill('x') }] })).toBeUndefined();
  });
});

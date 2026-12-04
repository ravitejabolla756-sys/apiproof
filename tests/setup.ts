import { beforeEach } from 'vitest';
import crypto from 'node:crypto';

// The candidate’s scan service is fail-closed unless the live GitHub rollout
// flag is enabled. Local tests use mocked providers and must opt into that
// explicit test-only contract; tests that exercise the disabled path override
// the value in their own setup.
beforeEach(() => {
  process.env.APIPROOF_ENABLE_LIVE_GITHUB = 'true';
  // Default SQLite fixtures require a seed password. Supply a fresh, process-
  // local test credential only when the caller has not explicitly provided
  // one. It is never logged or persisted and is not reused outside this run.
  if (!process.env.APIPROOF_LOCAL_SEED_PASSWORD) {
    process.env.APIPROOF_LOCAL_SEED_PASSWORD = crypto.randomBytes(32).toString('base64url');
  }
});

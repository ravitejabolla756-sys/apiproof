import { describe, expect, it } from 'vitest';
import { buildIdempotencyKey, classifyOperationalError, createCorrelationId, readSchedulerReadiness, retryDelayMs, shouldRetry } from '../apps/web/src/lib/server/operational-reliability.js';

describe('operational reliability contracts', () => {
  it('reports missing scheduler configuration as unavailable', () => {
    expect(readSchedulerReadiness({ NODE_ENV: 'production' })).toMatchObject({ status: 'unavailable', missing: ['MY_OWL_APP_URL', 'WORKER_AUTH_SECRET'] });
    expect(readSchedulerReadiness({ NODE_ENV: 'production', MY_OWL_APP_URL: 'https://myowl.example.test', WORKER_AUTH_SECRET: 's'.repeat(32) })).toMatchObject({ status: 'ready', missing: [] });
    expect(readSchedulerReadiness({ NODE_ENV: 'production', MY_OWL_APP_URL: 'http://localhost:3000', WORKER_AUTH_SECRET: 's'.repeat(32) }).status).toBe('unavailable');
  });

  it('bounds exponential retry and only retries retryable categories', () => {
    expect(retryDelayMs(1)).toBe(1_000);
    expect(retryDelayMs(20)).toBe(60_000);
    expect(shouldRetry('TRANSIENT_PROVIDER', 4)).toBe(true);
    expect(shouldRetry('AUTHORIZATION', 1)).toBe(false);
    expect(shouldRetry('TIMEOUT', 5)).toBe(false);
  });

  it('classifies failures without exposing error text and binds idempotency', () => {
    expect(classifyOperationalError(new Error('WORKER_AUTH_UNAVAILABLE'))).toBe('CONFIGURATION');
    expect(classifyOperationalError(new Error('REMOTE_PROVIDER_TIMEOUT'))).toBe('TIMEOUT');
    expect(classifyOperationalError(new Error('WORKSPACE_TENANT_MISMATCH'))).toBe('TENANT_SCOPE');
    expect(buildIdempotencyKey('scheduled-rescan', '2026-W49', 'repo-1')).toBe('scheduled-rescan:2026-W49:repo-1');
    expect(createCorrelationId()).toMatch(/^op_[a-f0-9]{24}$/);
  });
});

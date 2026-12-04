import { describe, expect, it } from 'vitest';
import { requireDisposablePostgresTarget } from './helpers/postgres-test-safety.js';

describe('destructive PostgreSQL integration target guard', () => {
  const safeUrl = 'postgresql://test:private@127.0.0.1:5432/apiproof_security';

  it('keeps the database suites disabled when no URL is configured', () => {
    expect(requireDisposablePostgresTarget(undefined, undefined)).toBeUndefined();
  });

  it('requires explicit opt-in before accepting any destructive target', () => {
    expect(() => requireDisposablePostgresTarget(safeUrl, undefined))
      .toThrow('DESTRUCTIVE_POSTGRES_TESTS_NOT_EXPLICITLY_ENABLED');
  });

  it('accepts only the dedicated local disposable database', () => {
    expect(requireDisposablePostgresTarget(safeUrl, 'true')).toBe(safeUrl);
    expect(() => requireDisposablePostgresTarget(
      'postgresql://test:private@db.example.test:5432/apiproof_security', 'true',
    )).toThrow('DISPOSABLE_POSTGRES_TEST_TARGET_REJECTED');
    expect(() => requireDisposablePostgresTarget(
      'postgresql://test:private@127.0.0.1:5432/production', 'true',
    )).toThrow('DISPOSABLE_POSTGRES_TEST_TARGET_REJECTED');
  });

  it('does not disclose the supplied connection URL in failures', () => {
    expect(() => requireDisposablePostgresTarget(
      'not-a-connection-secret', 'true',
    )).toThrow('DISPOSABLE_POSTGRES_TEST_URL_INVALID');
  });
});

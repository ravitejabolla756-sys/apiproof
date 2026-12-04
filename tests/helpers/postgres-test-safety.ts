const DISPOSABLE_DATABASE = 'apiproof_security';
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/**
 * Guards integration suites that drop schemas, tables, or roles. The test URL
 * must explicitly opt in and resolve to the dedicated local CI database.
 * The URL is returned unchanged and is never included in an error message.
 */
export function requireDisposablePostgresTarget(
  adminUrl: string | undefined,
  allowDestructiveTests: string | undefined,
): string | undefined {
  if (!adminUrl) return undefined;
  if (allowDestructiveTests !== 'true') {
    throw new Error('DESTRUCTIVE_POSTGRES_TESTS_NOT_EXPLICITLY_ENABLED');
  }

  let target: URL;
  try {
    target = new URL(adminUrl);
  } catch {
    throw new Error('DISPOSABLE_POSTGRES_TEST_URL_INVALID');
  }

  const database = decodeURIComponent(target.pathname.replace(/^\//, ''));
  if (!['postgres:', 'postgresql:'].includes(target.protocol)
    || !LOOPBACK_HOSTS.has(target.hostname.toLowerCase())
    || database !== DISPOSABLE_DATABASE) {
    throw new Error('DISPOSABLE_POSTGRES_TEST_TARGET_REJECTED');
  }

  return adminUrl;
}

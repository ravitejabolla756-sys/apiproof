import crypto from 'node:crypto';

export type SchedulerJobName = 'provider-changelog' | 'scheduled-rescan' | 'notification-digest';
export type OperationalErrorCategory = 'CONFIGURATION' | 'AUTHORIZATION' | 'TENANT_SCOPE' | 'TRANSIENT_PROVIDER' | 'TIMEOUT' | 'VALIDATION' | 'UNKNOWN';

export interface SchedulerReadiness {
  status: 'ready' | 'unavailable';
  appUrl: string | null;
  workerId: string;
  missing: readonly ('MY_OWL_APP_URL' | 'WORKER_AUTH_SECRET')[];
}

export function readSchedulerReadiness(environment: NodeJS.ProcessEnv = process.env): SchedulerReadiness {
  const rawUrl = environment.MY_OWL_APP_URL?.trim() ?? '';
  let appUrl: string | null = null;
  try {
    const parsed = new URL(rawUrl);
    const local = parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) && environment.NODE_ENV !== 'production';
    if ((parsed.protocol === 'https:' || local) && !parsed.username && !parsed.password && !parsed.hash && !parsed.search) appUrl = parsed.toString().replace(/\/$/, '');
  } catch { /* readiness remains unavailable */ }
  const missing: Array<'MY_OWL_APP_URL' | 'WORKER_AUTH_SECRET'> = [];
  if (!appUrl) missing.push('MY_OWL_APP_URL');
  if ((environment.WORKER_AUTH_SECRET?.trim().length ?? 0) < 32) missing.push('WORKER_AUTH_SECRET');
  return { status: missing.length === 0 ? 'ready' : 'unavailable', appUrl, workerId: environment.WORKER_ID?.trim() || 'github-actions-scheduler', missing };
}

export function retryDelayMs(attempt: number, baseMs = 1_000, maxMs = 60_000): number {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || !Number.isSafeInteger(baseMs) || baseMs < 1 || !Number.isSafeInteger(maxMs) || maxMs < baseMs) throw new Error('RETRY_INPUT_INVALID');
  return Math.min(maxMs, baseMs * (2 ** Math.min(attempt - 1, 16)));
}

export function classifyOperationalError(error: unknown): OperationalErrorCategory {
  const code = error instanceof Error ? error.message : String(error);
  if (/CONFIG|UNAVAILABLE|MISSING|SCHEMA/.test(code)) return 'CONFIGURATION';
  if (/UNAUTHORIZED|FORBIDDEN|AUTH/.test(code)) return 'AUTHORIZATION';
  if (/TENANT|WORKSPACE|REPOSITORY_SCOPE/.test(code)) return 'TENANT_SCOPE';
  if (/TIMEOUT|ETIMEDOUT|ABORT/.test(code)) return 'TIMEOUT';
  if (/RATE_LIMIT|PROVIDER|NETWORK|ECONN/.test(code)) return 'TRANSIENT_PROVIDER';
  if (/INVALID|MISMATCH|REQUIRED/.test(code)) return 'VALIDATION';
  return 'UNKNOWN';
}

export function shouldRetry(category: OperationalErrorCategory, attempt: number, maxAttempts = 5): boolean {
  if (!Number.isSafeInteger(attempt) || attempt < 1 || !Number.isSafeInteger(maxAttempts) || maxAttempts < 1) throw new Error('RETRY_INPUT_INVALID');
  return attempt < maxAttempts && (category === 'TRANSIENT_PROVIDER' || category === 'TIMEOUT' || category === 'UNKNOWN');
}

export function buildIdempotencyKey(job: SchedulerJobName, period: string, targetId: string): string {
  if (!/^[a-z-]{3,32}$/.test(job) || !/^[A-Za-z0-9._:-]{1,128}$/.test(period) || !/^[A-Za-z0-9._:-]{1,128}$/.test(targetId)) throw new Error('IDEMPOTENCY_INPUT_INVALID');
  return `${job}:${period}:${targetId}`;
}

export function createCorrelationId(): string {
  return `op_${crypto.randomBytes(12).toString('hex')}`;
}

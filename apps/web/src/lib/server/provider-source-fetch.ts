import { lookup } from 'node:dns/promises';
import https from 'node:https';
import { BlockList, isIP } from 'node:net';

const MAX_SOURCE_BYTES = 5_000_000;
const MAX_RESPONSE_HEADER_BYTES = 16_384;
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_FETCH_ATTEMPTS = 3;
const DEFAULT_RETRY_DELAY_MS = 250;
const MAX_RETRY_AFTER_MS = 5_000;

export type ResolveHost = (hostname: string, options: { all: true; verbatim: true }) => Promise<readonly { address: string }[]>;

export type SourceRow = {
  id: string;
  enabled?: number | boolean;
  content_hash: string | null;
  etag: string | null;
  last_modified: string | null;
};

export type SourceFetchOptions = {
  fetchImpl?: typeof fetch;
  resolveHost?: ResolveHost;
  timeoutMs?: number;
  retryDelayMs?: number;
};

export function createPinnedSourceLookup(address: string): NonNullable<https.RequestOptions['lookup']> {
  const family = isIP(address);
  if (!family) throw new Error('SOURCE_HOST_ADDRESS_INVALID');
  return ((_hostname, _options, callback) => callback(null, address, family)) as NonNullable<https.RequestOptions['lookup']>;
}

const blockedIpv4 = new BlockList();
for (const [range, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blockedIpv4.addSubnet(range, prefix, 'ipv4');

const blockedIpv6 = new BlockList();
for (const [range, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001::', 23], ['2001:db8::', 32],
  ['2002::', 16], ['3fff::', 20], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) blockedIpv6.addSubnet(range, prefix, 'ipv6');

function isPrivateAddress(address: string): boolean {
  const normalized = address.toLowerCase();
  const mappedIpv4 = normalized.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)?.[1]
    ?? normalized.match(/^0:0:0:0:0:ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/)?.slice(1)
      ?.map((part) => Number.parseInt(part, 16))
      .flatMap((part) => [part >> 8, part & 0xff])
      .join('.');
  if (mappedIpv4) return isPrivateAddress(mappedIpv4);
  const family = isIP(normalized);
  if (family === 4) return blockedIpv4.check(normalized, 'ipv4');
  if (family === 6) {
    // Only globally routable unicast currently falls in 2000::/3.
    const firstHextet = Number.parseInt(normalized.split(':')[0] || '0', 16);
    return firstHextet < 0x2000 || firstHextet > 0x3fff || blockedIpv6.check(normalized, 'ipv6');
  }
  return true;
}

async function assertOfficialUrl(rawUrl: string, sourceUrl: string, resolveHost: ResolveHost): Promise<{ url: URL; address: string }> {
  const url = new URL(rawUrl);
  const sourceHost = new URL(sourceUrl).hostname;
  if (url.protocol !== 'https:' || url.port || url.hostname !== sourceHost) throw new Error('SOURCE_URL_NOT_ALLOWLISTED');
  const addresses = await resolveHost(url.hostname, { all: true, verbatim: true });
  if (addresses.some((entry) => isPrivateAddress(entry.address))) throw new Error('SOURCE_HOST_RESOLVES_PRIVATE');
  const address = addresses[0]?.address;
  if (!address) throw new Error('SOURCE_HOST_DNS_UNAVAILABLE');
  return { url, address };
}

async function fetchPinnedHttps(url: URL, headers: Headers, address: string, timeoutMs: number): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    const request = https.request(url, {
      method: 'GET',
      headers: Object.fromEntries(headers.entries()),
      lookup: createPinnedSourceLookup(address),
      maxHeaderSize: MAX_RESPONSE_HEADER_BYTES,
      signal: AbortSignal.timeout(timeoutMs),
    }, (response) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;
      const fail = (error: Error): void => {
        if (settled) return;
        settled = true;
        reject(error);
      };
      response.on('data', (chunk: Buffer | string) => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += buffer.byteLength;
        if (total > MAX_SOURCE_BYTES) {
          const error = new Error('SOURCE_BODY_TOO_LARGE');
          response.destroy(error);
          request.destroy(error);
          fail(error);
          return;
        }
        chunks.push(buffer);
      });
      response.on('error', fail);
      response.on('end', () => {
        if (settled) return;
        settled = true;
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined) responseHeaders.set(name, Array.isArray(value) ? value.join(', ') : String(value));
        }
        const status = response.statusCode ?? 502;
        const body = [204, 205, 304].includes(status) ? null : Buffer.concat(chunks);
        resolve(new Response(body, { status, headers: responseHeaders }));
      });
    });
    request.on('error', reject);
    request.setTimeout(timeoutMs, () => request.destroy(new Error('SOURCE_TIMEOUT')));
    request.end();
  });
}

async function readBoundedBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE_BYTES) throw new Error('SOURCE_BODY_TOO_LARGE');
    return text;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      if (!next.value) continue;
      total += next.value.byteLength;
      if (total > MAX_SOURCE_BYTES) throw new Error('SOURCE_BODY_TOO_LARGE');
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString('utf8');
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isRetryableError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return error.name === 'AbortError' || error.name === 'TimeoutError' || error instanceof TypeError;
}

async function waitBeforeRetry(attempt: number, delayMs: number): Promise<void> {
  if (delayMs <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, delayMs * (2 ** (attempt - 1))));
}

function retryAfterMs(response: Response, nowMs = Date.now()): number | undefined {
  const value = response.headers.get('retry-after')?.trim();
  if (!value) return undefined;
  if (/^\d+$/.test(value)) return Math.min(Number(value) * 1_000, MAX_RETRY_AFTER_MS);
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return undefined;
  return Math.min(Math.max(0, timestamp - nowMs), MAX_RETRY_AFTER_MS);
}

export async function fetchOfficialSource(source: { sourceUrl: string }, row: SourceRow, options: SourceFetchOptions): Promise<{ status: number; body: string; etag: string | null; lastModified: string | null }> {
  if ((options.fetchImpl || options.resolveHost) && process.env.NODE_ENV !== 'test') throw new Error('SOURCE_FETCH_TEST_OVERRIDE_FORBIDDEN');
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolveHost = options.resolveHost ?? lookup;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  let currentUrl = source.sourceUrl;
  for (let redirectCount = 0; redirectCount <= 2; redirectCount += 1) {
    const { url, address } = await assertOfficialUrl(currentUrl, source.sourceUrl, resolveHost);
    const headers = new Headers({ accept: 'text/html, text/plain, application/json, application/xml;q=0.9' });
    if (row.etag) headers.set('if-none-match', row.etag);
    if (row.last_modified) headers.set('if-modified-since', row.last_modified);
    for (let attempt = 1; attempt <= MAX_FETCH_ATTEMPTS; attempt += 1) {
      let response: Response;
      try {
        response = options.fetchImpl
          ? await fetchImpl(url, { method: 'GET', headers, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) })
          : await fetchPinnedHttps(url, headers, address, timeoutMs);
      } catch (error) {
        if (attempt === MAX_FETCH_ATTEMPTS || !isRetryableError(error)) throw error;
        await waitBeforeRetry(attempt, retryDelayMs);
        continue;
      }
      if (response.status === 304) return { status: 304, body: '', etag: row.etag, lastModified: row.last_modified };
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) throw new Error('SOURCE_REDIRECT_WITHOUT_LOCATION');
        currentUrl = new URL(location, url).toString();
        break;
      }
      if (!response.ok) {
        if (attempt < MAX_FETCH_ATTEMPTS && isRetryableStatus(response.status)) {
          const providerDelay = retryAfterMs(response);
          await waitBeforeRetry(attempt, providerDelay === undefined ? retryDelayMs : providerDelay);
          continue;
        }
        throw new Error(`SOURCE_HTTP_${response.status}`);
      }
      const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      if (contentType && !['text/html', 'text/plain', 'application/json', 'application/xml', 'text/xml'].includes(contentType)) throw new Error('SOURCE_CONTENT_TYPE_UNSUPPORTED');
      return { status: response.status, body: await readBoundedBody(response), etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified') };
    }
  }
  throw new Error('SOURCE_REDIRECT_LIMIT');
}

import { describe, expect, it } from 'vitest';
import { createPinnedSourceLookup, fetchOfficialSource } from '../apps/web/src/lib/server/provider-source-fetch.js';

const source = { sourceUrl: 'https://provider.example/changelog' };
const row = { id: 'source-1', content_hash: null, etag: null, last_modified: null };
const okResponse = () => new Response('official source', { status: 200, headers: { 'content-type': 'text/plain' } });

describe('provider source DNS safety', () => {
  it('rejects IPv4-mapped IPv6 loopback answers before fetching', async () => {
    const fetchImpl = async () => okResponse();
    const resolveHost = async () => [{ address: '::ffff:127.0.0.1' }];

    await expect(fetchOfficialSource(source, row, { fetchImpl, resolveHost })).rejects.toThrow('SOURCE_HOST_RESOLVES_PRIVATE');
  });

  it('rejects hexadecimal IPv4-mapped IPv6 loopback answers before fetching', async () => {
    const fetchImpl = async () => okResponse();
    const resolveHost = async () => [{ address: '0:0:0:0:0:ffff:7f00:1' }];

    await expect(fetchOfficialSource(source, row, { fetchImpl, resolveHost })).rejects.toThrow('SOURCE_HOST_RESOLVES_PRIVATE');
  });

  it('rejects carrier-grade NAT DNS answers before fetching', async () => {
    const fetchImpl = async () => okResponse();
    const resolveHost = async () => [{ address: '100.64.0.1' }];

    await expect(fetchOfficialSource(source, row, { fetchImpl, resolveHost })).rejects.toThrow('SOURCE_HOST_RESOLVES_PRIVATE');
  });

  it('rejects a mixed public and private DNS answer set', async () => {
    const fetchImpl = async () => okResponse();
    const resolveHost = async () => [{ address: '8.8.8.8' }, { address: '10.0.0.4' }];

    await expect(fetchOfficialSource(source, row, { fetchImpl, resolveHost })).rejects.toThrow('SOURCE_HOST_RESOLVES_PRIVATE');
  });

  it('rejects NAT64 and special-purpose IPv6 DNS answers', async () => {
    const fetchImpl = async () => okResponse();
    const nat64 = async () => [{ address: '64:ff9b::a00:1' }];
    const protocolAssignment = async () => [{ address: '2001:20::1' }];

    await expect(fetchOfficialSource(source, row, { fetchImpl, resolveHost: nat64 })).rejects.toThrow('SOURCE_HOST_RESOLVES_PRIVATE');
    await expect(fetchOfficialSource(source, row, { fetchImpl, resolveHost: protocolAssignment })).rejects.toThrow('SOURCE_HOST_RESOLVES_PRIVATE');
  });

  it('pins the HTTPS lookup callback to the validated address', async () => {
    const pinnedLookup = createPinnedSourceLookup('93.184.216.34');
    const result = await new Promise<{ address: string; family: number }>((resolve, reject) => {
      pinnedLookup('provider.example', {}, (error, address, family) => {
        if (error) reject(error);
        else if (typeof address === 'string' && typeof family === 'number') resolve({ address, family });
        else reject(new Error('Expected one pinned address'));
      });
    });

    expect(result).toEqual({ address: '93.184.216.34', family: 4 });
  });

  it('allows a public address and returns the bounded response', async () => {
    let requests = 0;
    const fetchImpl = async () => {
      requests += 1;
      return okResponse();
    };
    const resolveHost = async () => [{ address: '8.8.8.8' }];

    await expect(fetchOfficialSource(source, row, { fetchImpl, resolveHost })).resolves.toMatchObject({ status: 200, body: 'official source' });
    expect(requests).toBe(1);
  });
});

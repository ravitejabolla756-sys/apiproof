import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { compareOpenApiContractsAtRevisions } from '../packages/analyzers/src/openapi/repository-comparison.js';
import { compareOpenApiContracts, type OpenApiContractSource } from '../packages/analyzers/src/openapi/contract-comparison.js';

const shaA = 'a'.repeat(40);
const shaB = 'b'.repeat(40);
const source = (sha: string, content: string, path = 'openapi.yaml', repositoryId = 'repo-1'): OpenApiContractSource => {
  const bytes = Buffer.from(content, 'utf8');
  const hash = createHash(sha.length === 64 ? 'sha256' : 'sha1').update(`blob ${bytes.length}\0`, 'utf8').update(bytes).digest('hex');
  return { repositoryId, sha, blobSha: hash, commitBlobSha: hash, path, content };
};
const document = (version: 'before' | 'after') => {
  const orderOperation = {
    parameters: [{ in: 'path', name: 'id', required: true, schema: { type: version === 'before' ? 'string' : 'integer' } }],
    responses: { '200': { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Order' } } } } },
  };
  const paths: Record<string, unknown> = { '/orders/{id}': { get: orderOperation } };
  if (version === 'before') paths['/legacy'] = { get: { responses: { '200': { description: 'ok' } } } };
  const properties = version === 'before' ? { id: { type: 'string' }, note: { type: 'string' } } : { id: { type: 'string' }, state: { type: 'string' } };
  const required = version === 'before' ? ['id', 'note'] : ['id', 'state'];
  return JSON.stringify({ openapi: '3.1.0', info: { title: 'Orders', version: version === 'before' ? '1' : '2' }, paths, components: { schemas: { Order: { type: 'object', required, properties } } } });
};

describe('OpenAPI exact-SHA contract comparison', () => {
  it('loads both documents through the repository reader at the requested exact commit SHAs', async () => {
    const reads: Array<[string, string]> = [];
    const reader = {
      async getRepository() { return { installationId: 'test-installation', repositoryId: 'repo-1', owner: 'fixture', repository: 'api', defaultBranch: 'main' }; },
      async readFileWithMetadata(path: string, sha: string) {
        reads.push([path, sha]);
        const content = document(sha === shaA ? 'before' : 'after');
        const blobSha = source(sha, content).blobSha;
        return { path, blobSha, content };
      },
    };
    const result = await compareOpenApiContractsAtRevisions(reader, { path: 'openapi.yaml', beforeSha: shaA, afterSha: shaB });
    expect(reads).toEqual([['openapi.yaml', shaA], ['openapi.yaml', shaB]]);
    expect(result).toMatchObject({ status: 'COMPLETE', repositoryId: 'repo-1', beforeSha: shaA, afterSha: shaB });
  });

  it('fails closed if the exact-revision provider resolves a different path', async () => {
    const reader = {
      async getRepository() { return { installationId: 'test-installation', repositoryId: 'repo-1', owner: 'fixture', repository: 'api', defaultBranch: 'main' }; },
      async readFileWithMetadata() { return { path: 'other.yaml', blobSha: 'a'.repeat(40), content: '{}' }; },
    };
    const result = await compareOpenApiContractsAtRevisions(reader, { path: 'openapi.yaml', beforeSha: shaA, afterSha: shaB });
    expect(result.status).toBe('FAILED');
    expect(result.limitations).toContain('OPENAPI_SOURCE_IDENTITY_MISMATCH');
  });

  it('finds removed operations, required parameters and properties, and changed request/response schema', () => {
    const result = compareOpenApiContracts(source(shaA, document('before')), source(shaB, document('after')));
    expect(result.status).toBe('COMPLETE');
    expect(result.breakingCount).toBeGreaterThanOrEqual(3);
    expect(result.changes.map((change) => change.kind)).toEqual(expect.arrayContaining([
      'operation-removed', 'schema-type-changed', 'property-became-required', 'property-removed',
    ]));
    expect(result.beforeDigest).not.toBe(result.afterDigest);
    expect(result.beforeSha).toBe(shaA);
    expect(result.afterSha).toBe(shaB);
    expect(result.changes.find((change) => change.kind === 'property-became-required')?.severity).toBe('NON_BREAKING');
    expect(result.changes.find((change) => change.kind === 'property-no-longer-required')?.severity).toBe('BREAKING');
  });

  it('classifies additive optional operations and fields as non-breaking', () => {
    const response = (properties: Record<string, unknown>) => ({ description: 'ok', content: { 'application/json': { schema: { type: 'object', properties } } } });
    const before = JSON.stringify({ openapi: '3.0.3', info: { title: 'x', version: '1' }, paths: {
      '/x': { get: { responses: { '200': response({ id: { type: 'string' } }) } } },
    } });
    const after = JSON.stringify({ openapi: '3.0.3', info: { title: 'x', version: '2' }, paths: {
      '/x': { get: { responses: { '200': response({ id: { type: 'string' }, label: { type: 'string' } }) } } },
      '/y': { post: { responses: { '201': { description: 'created' } } } },
    } });
    const result = compareOpenApiContracts(source(shaA, before), source(shaB, after));
    expect(result.status).toBe('COMPLETE');
    expect(result.breakingCount).toBe(0);
    expect(result.nonBreakingCount).toBe(2);
  });

  it('classifies a newly required input parameter as breaking and leaves nullable changes explicitly unknown', () => {
    const operation = (nullable: boolean, parameter?: unknown) => {
      const schema = { type: 'object', properties: { id: { type: 'string', nullable } } };
      return {
        ...(parameter ? { parameters: [parameter] } : {}),
        responses: { '200': { description: 'ok', content: { 'application/json': { schema } } } },
      };
    };
    const before = JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths: { '/x': { get: operation(true) } } });
    const after = JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '2' }, paths: { '/x': { get: operation(false, { in: 'query', name: 'tenant', required: true, schema: { type: 'string' } }) } } });
    const result = compareOpenApiContracts(source(shaA, before), source(shaB, after));
    expect(result.changes.find((change) => change.kind === 'parameter-added')).toMatchObject({ severity: 'BREAKING' });
    expect(result.changes.find((change) => change.path.endsWith('.nullable'))).toMatchObject({ severity: 'UNKNOWN' });
  });

  it('surfaces parameter serialization changes as unknown contract changes', () => {
    const spec = (style: string) => JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths: {
      '/x': { get: { parameters: [{ in: 'query', name: 'filter', style, schema: { type: 'string' } }], responses: { '200': { description: 'ok' } } } },
    } });
    const result = compareOpenApiContracts(source(shaA, spec('form')), source(shaB, spec('space')));
    expect(result.status).toBe('COMPLETE');
    expect(result.changes).toContainEqual(expect.objectContaining({ kind: 'parameter-serialization-changed', severity: 'UNKNOWN' }));
  });

  it('marks external and unresolved references incomplete instead of assuming compatibility', () => {
    const before = JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths: {
      '/x': { get: { responses: { '200': { description: 'ok', content: { 'application/json': { schema: { $ref: 'https://example.invalid/schema.json' } } } } } } },
    } });
    const result = compareOpenApiContracts(source(shaA, before), source(shaB, before.replace('example.invalid/schema.json', 'missing')));
    expect(result.status).toBe('INCOMPLETE');
    expect(result.limitations).toContain('OPENAPI_EXTERNAL_REFERENCE_UNSUPPORTED');
  });

  it('marks reference siblings incomplete because their meaning varies by OpenAPI version', () => {
    const response = { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/Value', type: 'string' } } } };
    const body = JSON.stringify({
      openapi: '3.0.3',
      info: { title: 'x', version: '1' },
      paths: { '/x': { get: { responses: { '200': response } } } },
      components: { schemas: { Value: { type: 'string' } } },
    });
    const result = compareOpenApiContracts(source(shaA, body), source(shaB, body));
    expect(result.status).toBe('INCOMPLETE');
    expect(result.limitations).toContain('OPENAPI_REFERENCE_SIBLINGS_UNSUPPORTED');
  });

  it('parses YAML and marks schema composition or OpenAPI-version changes incomplete', () => {
    const before = `openapi: 3.0.3\ninfo: { title: Sample, version: '1' }\npaths:\n  /x:\n    get:\n      responses:\n        '200':\n          description: ok\n          content:\n            application/json:\n              schema:\n                type: object\n                properties:\n                  id: { type: string }\n`;
    const after = `openapi: 3.1.0\ninfo: { title: Sample, version: '2' }\npaths:\n  /x:\n    get:\n      responses:\n        '200':\n          description: ok\n          content:\n            application/json:\n              schema:\n                oneOf:\n                  - { type: string }\n                  - { type: integer }\n`;
    const result = compareOpenApiContracts(source(shaA, before), source(shaB, after));
    expect(result.status).toBe('INCOMPLETE');
    expect(result.limitations).toContain('OPENAPI_SCHEMA_OR_WIRE_FEATURE_UNSUPPORTED');
    expect(result.limitations).toContain('OPENAPI_SPEC_VERSION_CHANGED');
  });

  it('stops comparing after the operation budget and reports incomplete results', () => {
    const paths = Object.fromEntries(Array.from({ length: 501 }, (_, index) => [`/x${index}`, { get: { responses: { '204': { description: 'no content' } } } } ]));
    const body = JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths });
    const result = compareOpenApiContracts(source(shaA, body), source(shaB, body));
    expect(result.status).toBe('INCOMPLETE');
    expect(result.limitations).toContain('OPENAPI_OPERATION_LIMIT');
  });

  it('does not claim completeness for malformed operation or parameter shapes', () => {
    const malformed = JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths: {
      '/x': {
        parameters: [{ in: 'path', name: 'id', required: false, schema: { type: 'string' } }],
        get: { parameters: 'not-an-array', responses: {} },
      },
    } });
    const result = compareOpenApiContracts(source(shaA, malformed), source(shaB, malformed));
    expect(result.status).toBe('INCOMPLETE');
    expect(result.limitations).toEqual(expect.arrayContaining([
      'OPENAPI_PARAMETER_SHAPE_UNSUPPORTED', 'OPENAPI_RESPONSES_MISSING_OR_INVALID',
    ]));
  });

  it('reports incomplete when recursive schema depth is reached', () => {
    const deep = (depth: number): unknown => depth === 0 ? { type: 'string' } : { type: 'object', properties: { child: deep(depth - 1) } };
    const deepDocument = JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths: {
      '/x': { get: { responses: { '200': { description: 'ok', content: { 'application/json': { schema: deep(140) } } } } } },
    } });
    const deepResult = compareOpenApiContracts(source(shaA, deepDocument), source(shaB, deepDocument));
    expect(deepResult.status).toBe('INCOMPLETE');
    expect(deepResult.limitations).toContain('OPENAPI_DOCUMENT_DEPTH_LIMIT');
  });

  it('reports incomplete when the document node budget is reached', () => {
    const manyNodes = Array.from({ length: 20_100 }, (_, index) => index);
    const broadDocument = JSON.stringify({ openapi: '3.1.0', info: { title: 'x', version: '1' }, paths: {
      '/x': { get: { responses: { '200': { description: 'ok' } } } },
    }, 'x-metadata': manyNodes });
    const broadResult = compareOpenApiContracts(source(shaA, broadDocument), source(shaB, broadDocument));
    expect(broadResult.status).toBe('INCOMPLETE');
    expect(broadResult.limitations).toContain('OPENAPI_DOCUMENT_NODE_LIMIT');
  }, 60_000);

  it('fails on malformed, unsupported, oversized, or mismatched exact-source identities', () => {
    const invalid = compareOpenApiContracts(source(shaA, 'openapi: [unterminated'), source(shaB, '{}'));
    expect(invalid.status).toBe('FAILED');
    expect(invalid.limitations.length).toBeGreaterThan(0);
    expect(compareOpenApiContracts(source(shaA, ' '.repeat(2 * 1024 * 1024 + 1)), source(shaB, ' ')).limitations)
      .toContain('OPENAPI_DOCUMENT_SIZE_LIMIT');
    expect(compareOpenApiContracts(source('not-a-sha', '{}'), source(shaB, '{}')).limitations)
      .toContain('OPENAPI_SOURCE_IDENTITY_MISMATCH');
    const tampered = source(shaA, '{}');
    tampered.blobSha = '0'.repeat(40);
    expect(compareOpenApiContracts(tampered, source(shaB, '{}')).limitations)
      .toContain('OPENAPI_SOURCE_IDENTITY_MISMATCH');
    const unbound = source(shaA, '{}');
    unbound.commitBlobSha = '0'.repeat(40);
    expect(compareOpenApiContracts(unbound, source(shaB, '{}')).limitations)
      .toContain('OPENAPI_SOURCE_IDENTITY_MISMATCH');
    expect(compareOpenApiContracts(source(shaA, '{}'), source(shaB, '{}', 'other.yaml')).status).toBe('FAILED');
  });
});

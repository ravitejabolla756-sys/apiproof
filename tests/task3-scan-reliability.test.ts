import { describe, expect, it, vi } from 'vitest';
import { fetchRemoteRepositoryFiles } from '../apps/web/src/lib/server/github.js';
import type { GitHubAppSourceControlProvider } from '@apiproof/core';

function provider(tree: string[], files: Record<string, string>, sha = 'baseline-sha', truncated = false) {
  return {
    getDefaultBranch: vi.fn().mockResolvedValue({ name: 'trunk', sha }),
    readTree: vi.fn().mockResolvedValue(tree),
    readTreeWithMetadata: vi.fn().mockResolvedValue({ paths: tree, truncated }),
    readFile: vi.fn().mockImplementation(async (filePath: string) => {
      if (!(filePath in files)) throw new Error('GITHUB_FILE_NOT_FOUND');
      return files[filePath];
    }),
  } as unknown as GitHubAppSourceControlProvider;
}

describe('Task 3 — fail-closed GitHub scan snapshots', () => {
  it('returns a complete source snapshot at the requested SHA', async () => {
    const source = provider(['package.json', 'src/index.ts'], {
      'package.json': '{"dependencies":{"stripe":"1.0.0"}}',
      'src/index.ts': 'export const value = 1;\n',
    });

    const result = await fetchRemoteRepositoryFiles(source, 'baseline-sha');

    expect(result.headSha).toBe('baseline-sha');
    expect(result.defaultBranch).toBe('trunk');
    expect(result.files.get('src/index.ts')).toBe('export const value = 1;\n');
    expect(result.snapshotComplete).toBe(true);
  });

  it('retrieves only the exact repository policy path from hidden paths', async () => {
    const policyPath = '.apiproof/compatibility-policy.json';
    const source = provider([policyPath, '.github/workflows/ci.yml', 'src/index.ts'], {
      [policyPath]: '{"schemaVersion":1}',
      '.github/workflows/ci.yml': 'name: CI',
      'src/index.ts': 'export const value = 1;\n',
    });
    const result = await fetchRemoteRepositoryFiles(source, 'baseline-sha');
    expect(result.files.has(policyPath)).toBe(true);
    expect(result.files.has('.github/workflows/ci.yml')).toBe(false);
    expect(result.files.has('src/index.ts')).toBe(true);
  });

  it('retrieves supported language sources and reports truncated GitHub trees as incomplete', async () => {
    const tree = ['go.mod', 'cmd/main.go', 'pyproject.toml', 'src/main.py', 'pom.xml', 'src/Main.java', 'Demo.csproj', 'src/Main.cs'];
    const source = provider(tree, Object.fromEntries(tree.map((file) => [file, 'fixture'])), 'baseline-sha', true);
    const result = await fetchRemoteRepositoryFiles(source, 'baseline-sha');
    expect([...result.files.keys()].sort()).toEqual([...tree].sort());
    expect(result.snapshotComplete).toBe(false);
  });

  it('fails closed when a provider exposes no authoritative tree truncation metadata', async () => {
    const source = provider(['package.json'], { 'package.json': '{}' });
    Reflect.deleteProperty(source, 'readTreeWithMetadata');
    const result = await fetchRemoteRepositoryFiles(source, 'baseline-sha');
    expect(result.snapshotComplete).toBe(false);
  });

  it('rejects a partial snapshot when any analyzable source file cannot be read', async () => {
    const source = provider(['package.json', 'src/missing.ts'], {
      'package.json': '{}',
    });

    await expect(fetchRemoteRepositoryFiles(source, 'baseline-sha'))
      .rejects.toThrow('GITHUB_READ_FAILED:file:src/missing.ts@baseline-sha');
  });

  it('rejects binary source instead of reporting a successful scan', async () => {
    const source = provider(['src/binary.ts'], {
      'src/binary.ts': 'const binary = "\u0000";',
    });

    await expect(fetchRemoteRepositoryFiles(source, 'baseline-sha'))
      .rejects.toThrow('GITHUB_BINARY_FILE_UNSUPPORTED:src/binary.ts');
  });
});

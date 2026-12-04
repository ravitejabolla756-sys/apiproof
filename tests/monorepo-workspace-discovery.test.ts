import { describe, expect, it } from 'vitest';
import { discoverRepositoryWorkspace } from '../packages/analyzers/src/workspace-discovery.js';
import { RepositoryWorkspaceSchema } from '../packages/shared/src/intelligence.js';

describe('bounded repository workspace discovery', () => {
  it('discovers mixed npm, Go, and Python packages with deterministic local links', () => {
    const result = discoverRepositoryWorkspace({ repositoryId: 'repo-1', workspaceId: 'workspace-1', snapshotComplete: true, files: {
      'apps/web/package.json': JSON.stringify({ name: '@sample/web', dependencies: { '@sample/shared': 'workspace:*', react: '^19.0.0' } }),
      'apps/web/src/main.tsx': 'export const main = 1;',
      'packages/shared/package.json': JSON.stringify({ name: '@sample/shared', peerDependencies: { react: '^19.0.0' } }),
      'packages/shared/src/index.ts': 'export const shared = 1;',
      'services/api/go.mod': 'module example.test/project/api\n\nrequire example.test/project/shared v0.0.0\n\nreplace example.test/project/shared => ../overrides\n',
      'services/shared/go.mod': 'module example.test/project/shared\n',
      'services/overrides/go.mod': 'module example.test/project/overrides\n',
      'services/worker/pyproject.toml': '[project]\nname = "worker"\ndependencies = [\n  "httpx>=0.27,<1",\n]\n[project.optional-dependencies]\ntest = ["pytest>=8"]\n',
      'README.md': 'not package metadata',
    } });

    expect(result.diagnostics).toEqual([]);
    expect(result.status).toBe('COMPLETE');
    const web = result.workspace.packages.find((pkg) => pkg.name === '@sample/web');
    const shared = result.workspace.packages.find((pkg) => pkg.name === '@sample/shared');
    const api = result.workspace.packages.find((pkg) => pkg.path === 'services/api');
    const goShared = result.workspace.packages.find((pkg) => pkg.path === 'services/overrides');
    const python = result.workspace.packages.find((pkg) => pkg.path === 'services/worker');
    expect(web?.language).toBe('typescript');
    expect(web?.dependencies.find((dependency) => dependency.name === '@sample/shared')?.workspacePackageId).toBe(shared?.id);
    expect(api?.dependencies.find((dependency) => dependency.name === 'example.test/project/shared')?.workspacePackageId).toBe(goShared?.id);
    expect(python?.dependencies.map((dependency) => dependency.name)).toEqual(['httpx', 'pytest']);
    expect(result.workspace.packages).toHaveLength(6);
  });

  it('marks malformed, unsupported, and unresolved manifest evidence incomplete', () => {
    const result = discoverRepositoryWorkspace({ repositoryId: 'repo-2', workspaceId: 'workspace-2', snapshotComplete: true, files: {
      'apps/broken/package.json': '{ invalid',
      'services/java/pom.xml': '<project/>',
      'services/worker/requirements.txt': '-r missing-requirements.txt\nhttpx>=0.27\n',
      './legacy/package.json': '{"name":"ambiguous-path"}',
    } });

    expect(result.status).toBe('INCOMPLETE');
    expect(result.diagnostics.map((diagnostic) => diagnostic.code)).toEqual(expect.arrayContaining(['MANIFEST_PARSE_FAILED', 'MANIFEST_UNSUPPORTED', 'DEPENDENCY_UNPARSED']));
  });

  it('never reports complete when the captured file scope is not proven complete', () => {
    const result = discoverRepositoryWorkspace({ repositoryId: 'repo-3', workspaceId: 'workspace-3', snapshotComplete: false, files: {
      'package.json': '{"name":"root","dependencies":{"left-pad":"1.3.0"}}',
    } });

    expect(result.status).toBe('INCOMPLETE');
    expect(result.diagnostics[0]?.code).toBe('SNAPSHOT_INCOMPLETE');
  });

  it('rejects unterminated Python and Go dependency blocks as incomplete', () => {
    const result = discoverRepositoryWorkspace({ repositoryId: 'repo-8', workspaceId: 'workspace-8', snapshotComplete: true, files: {
      'python/pyproject.toml': '[project]\nname = "broken"\ndependencies = [\n  "httpx>=0.27",\n',
      'go/go.mod': 'module example.test/broken\nrequire (\n  example.test/pkg v1.0.0\n',
    } });

    expect(result.status).toBe('INCOMPLETE');
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'MANIFEST_PARSE_FAILED')).toBe(true);
  });

  it('rejects workspace dependency references that do not resolve inside the same workspace', () => {
    expect(RepositoryWorkspaceSchema.safeParse({ repositoryId: 'repo-4', workspaceId: 'workspace-4', packages: [
      { id: 'one', repositoryId: 'repo-4', path: '.', language: 'javascript', manifestPaths: ['package.json'], dependencies: [{ name: 'missing', declaredVersion: 'workspace:*', ecosystem: 'npm', workspacePackageId: 'outside' }] },
    ] }).success).toBe(false);
  });

  it('caps manifest dependency discovery without claiming a complete package map', () => {
    const dependencies = Object.fromEntries(Array.from({ length: 10_001 }, (_, index) => [`package-${index}`, '^1.0.0']));
    const result = discoverRepositoryWorkspace({ repositoryId: 'repo-5', workspaceId: 'workspace-5', snapshotComplete: true, files: {
      'package.json': JSON.stringify({ name: 'large-workspace', dependencies }),
    } });

    expect(result.status).toBe('INCOMPLETE');
    expect(result.diagnostics.some((diagnostic) => diagnostic.code === 'MANIFEST_LIMIT')).toBe(true);
    expect(result.workspace.packages[0]?.dependencies).toHaveLength(10_000);
  });

  it('uses an exact-version Go replacement ahead of the wildcard replacement', () => {
    const result = discoverRepositoryWorkspace({ repositoryId: 'repo-6', workspaceId: 'workspace-6', snapshotComplete: true, files: {
      'services/api/go.mod': 'module example.test/api\n\nrequire example.test/shared v1.0.0\n\nreplace (\n  example.test/shared => ../default\n  example.test/shared v1.0.0 => ../v1\n)\n',
      'services/default/go.mod': 'module example.test/default\n',
      'services/v1/go.mod': 'module example.test/v1\n',
    } });
    const api = result.workspace.packages.find((pkg) => pkg.path === 'services/api');
    const exact = result.workspace.packages.find((pkg) => pkg.path === 'services/v1');

    expect(result.status).toBe('COMPLETE');
    expect(api?.dependencies[0]?.workspacePackageId).toBe(exact?.id);
  });

  it('caps total dependency evidence across packages', () => {
    const dependencies = Object.fromEntries(Array.from({ length: 10_000 }, (_, index) => [`dependency-${index}`, '^1.0.0']));
    const files = Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`packages/pkg-${index}/package.json`, JSON.stringify({ name: `pkg-${index}`, dependencies })]));
    const result = discoverRepositoryWorkspace({ repositoryId: 'repo-7', workspaceId: 'workspace-7', snapshotComplete: true, files });

    expect(result.status).toBe('INCOMPLETE');
    expect(result.diagnostics.some((diagnostic) => diagnostic.message.includes('total dependency-evidence limit'))).toBe(true);
    expect(result.workspace.packages.reduce((total, pkg) => total + pkg.dependencies.length, 0)).toBe(50_000);
  });
});

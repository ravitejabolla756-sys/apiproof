import { describe, expect, it } from 'vitest';
import { deriveMigrationSnapshotScope, isMigrationSnapshotAnalyzerMetadata } from '../apps/web/src/lib/server/migration-snapshot-scope.js';

describe('migration verification recipe scope', () => {
  it('excludes dependency and VCS metadata before discovering required manifests', () => {
    const scope = deriveMigrationSnapshotScope([
      'src/client.ts',
      'package.json',
      'node_modules/openai/package.json',
      'node_modules/openai/index.js',
      '.git/config',
      'README.md',
    ]);

    expect(scope.requiredScope).toEqual(['package.json', 'src/client.ts']);
    expect(scope.safeExclusions).toEqual([
      { file: '.git/config', reason: 'VCS_METADATA' },
      { file: 'README.md', reason: 'NON_SOURCE_DOCUMENT_OR_ASSET' },
      { file: 'node_modules/openai/index.js', reason: 'DEPENDENCY_DIRECTORY' },
      { file: 'node_modules/openai/package.json', reason: 'DEPENDENCY_DIRECTORY' },
    ]);
    expect(isMigrationSnapshotAnalyzerMetadata('package.json')).toBe(true);
    expect(isMigrationSnapshotAnalyzerMetadata('node_modules/openai/package.json')).toBe(false);
  });

  it('keeps unsupported and unclassified repository inputs in required scope', () => {
    const scope = deriveMigrationSnapshotScope(['src/client.ts', 'app.py', 'generated/config.bin']);

    expect(scope.requiredScope).toEqual(['app.py', 'generated/config.bin', 'src/client.ts']);
    expect(scope.unsupportedFiles).toEqual(['app.py']);
    expect(scope.unclassifiedFiles).toEqual(['app.py', 'generated/config.bin']);
  });
});

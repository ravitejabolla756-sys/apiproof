export type MigrationSnapshotSafeExclusionReason = 'VCS_METADATA' | 'DEPENDENCY_DIRECTORY' | 'NON_SOURCE_DOCUMENT_OR_ASSET';

export interface MigrationSnapshotScope {
  requiredScope: string[];
  safeExclusions: Array<{ file: string; reason: MigrationSnapshotSafeExclusionReason }>;
  unsupportedFiles: string[];
  unclassifiedFiles: string[];
}

const SOURCE_EXTENSION = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i;
const UNSUPPORTED_SOURCE_EXTENSION = /\.(?:vue|svelte|astro|mdx|html?|dart|py|pyi|go|java|kt|kts|cs|rb|php|rs|swift|m|mm|c|h|cc|cpp|cxx|scala|sc|ex|exs|clj|cljs|fs|fsx|vb|r|R|ipynb|sh|bash|zsh|fish|pl|pm|sql|graphql|gql|sol|elm|wxs|wxml)$/i;
const DEPENDENCY_METADATA = /(^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml|yarn\.lock|pnpm-workspace\.yaml|tsconfig(?:\.[^/]+)?\.json)$/;
const ANALYZER_METADATA = /(^|\/)(?:package\.json|package-lock\.json|pnpm-lock\.yaml)$/;
function safeDirectoryReason(file: string): MigrationSnapshotSafeExclusionReason | undefined {
  const segments = file.split('/');
  if (segments.some((segment) => segment.toLowerCase() === '.git')) return 'VCS_METADATA';
  if (segments.some((segment) => segment.toLowerCase() === 'node_modules')) return 'DEPENDENCY_DIRECTORY';
  return undefined;
}

function safeNonSourceFile(file: string): boolean {
  const basename = file.split('/').at(-1)!.toLowerCase();
  return /\.(?:md|mdown|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|pdf|mp[34]|webm|zip|gz|br)$/i.test(file)
    || /^(?:readme|license|licence|notice|changelog|authors|contributors)(?:\..*)?$/.test(basename)
    || ['.gitignore', '.gitattributes', '.editorconfig'].includes(basename);
}

/**
 * Establishes the conservative repository-wide input scope used by migration
 * verification. Dependency and VCS paths are excluded before metadata
 * discovery so nested manifests cannot accidentally become required app input.
 */
export function deriveMigrationSnapshotScope(discoveredFiles: readonly string[]): MigrationSnapshotScope {
  const uniqueFiles = [...new Set(discoveredFiles)].sort();
  const applicationFiles = uniqueFiles.filter((file) => !safeDirectoryReason(file));
  const sourceFiles = applicationFiles.filter((file) => SOURCE_EXTENSION.test(file));
  const metadataFiles = applicationFiles.filter((file) => DEPENDENCY_METADATA.test(file));
  const knownScopeFiles = new Set([...sourceFiles, ...metadataFiles]);
  const unclassifiedFiles = applicationFiles.filter((file) => !knownScopeFiles.has(file)
    && !safeNonSourceFile(file));
  const unsupportedFiles = applicationFiles.filter((file) => UNSUPPORTED_SOURCE_EXTENSION.test(file));
  const requiredScope = [...new Set([...knownScopeFiles, ...unclassifiedFiles])].sort();
  const safeExclusions = uniqueFiles.flatMap((file) => {
    const directoryReason = safeDirectoryReason(file);
    if (directoryReason) return [{ file, reason: directoryReason }];
    if (!requiredScope.includes(file) && safeNonSourceFile(file)) return [{ file, reason: 'NON_SOURCE_DOCUMENT_OR_ASSET' as const }];
    return [];
  });

  return { requiredScope, safeExclusions, unsupportedFiles, unclassifiedFiles };
}

export function isMigrationSnapshotAnalyzerMetadata(file: string): boolean {
  return !safeDirectoryReason(file) && ANALYZER_METADATA.test(file);
}

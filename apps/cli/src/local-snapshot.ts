import { execFile } from 'node:child_process';
import { open, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { AnalysisError, EXCLUDED_DIRECTORIES, REPOSITORY_COMPATIBILITY_POLICY_PATH, RepositoryCompatibilityPolicySchema, type RepositoryCompatibilityPolicy } from '@apiproof/shared';

const execFileAsync = promisify(execFile);
const BOUNDS = { entries: 50_000, files: 5_000, depth: 64, fileBytes: 1_048_576, totalBytes: 33_554_432 } as const;
const SAFE_NON_SOURCE = /\.(?:md|mdown|txt|rst|adoc|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|otf|pdf|mp[34]|webm|zip|gz|br)$/i;
const DEPENDENCY_OR_SOURCE = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|pyi|go|java|kt|kts|cs|json|ya?ml|toml|lock|xml|gradle|mod|sum|txt|properties|config|csproj|sln)$/i;

export interface LocalRepositorySnapshot {
  root: string;
  commitSha: string;
  files: Map<string, string>;
  discoveredFiles: string[];
  safeExcludedFiles: string[];
  limitations: string[];
  complete: boolean;
  policy?: RepositoryCompatibilityPolicy;
}

/** Reads a bounded text snapshot without following symlinks or executing project code. */
export async function loadLocalRepositorySnapshot(repositoryPath: string): Promise<LocalRepositorySnapshot> {
  let root: string;
  try { root = await realpath(path.resolve(repositoryPath)); }
  catch { throw new AnalysisError('INVALID_REPOSITORY', 'Repository path is unavailable.'); }
  let commitSha: string;
  try {
    const [head, status] = await Promise.all([
      execFileAsync('git', ['-C', root, 'rev-parse', '--verify', 'HEAD'], { windowsHide: true }),
      execFileAsync('git', ['-C', root, 'status', '--porcelain=v1', '--untracked-files=all'], { windowsHide: true }),
    ]);
    const gitRoot = await execFileAsync('git', ['-C', root, 'rev-parse', '--show-toplevel'], { windowsHide: true });
    if (await realpath(gitRoot.stdout.trim()) !== root) throw new AnalysisError('INVALID_REPOSITORY', 'Scan the Git repository root, not a subdirectory.');
    if (status.stdout.trim()) throw new AnalysisError('WORKTREE_DIRTY', 'Commit-bound local scans require a clean worktree.');
    commitSha = head.stdout.trim();
    if (!/^[a-f0-9]{40,64}$/i.test(commitSha)) throw new AnalysisError('INVALID_REPOSITORY', 'Git did not return a valid commit SHA.');
  } catch (error) {
    if (error instanceof AnalysisError) throw error;
    throw new AnalysisError('INVALID_REPOSITORY', 'A readable Git commit is required for exact-SHA scanning.');
  }

  const files = new Map<string, string>();
  const discoveredFiles: string[] = [];
  const safeExcludedFiles: string[] = [];
  const limitations = new Set<string>();
  let entriesSeen = 0;
  let totalBytes = 0;
  let policy: RepositoryCompatibilityPolicy | undefined;
  const readRepositoryPolicy = async (directory: string): Promise<void> => {
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch { limitations.add('REPOSITORY_POLICY_UNREADABLE'); return; }
    for (const entry of entries) {
      if (entry.name !== 'compatibility-policy.json' || !entry.isFile()) {
        limitations.add(`HIDDEN_PATH_NOT_ANALYZED:.apiproof/${entry.name}`);
        continue;
      }
      const policyPath = path.join(directory, entry.name);
      const relative = REPOSITORY_COMPATIBILITY_POLICY_PATH;
      discoveredFiles.push(relative);
      try {
        const committed = await execFileAsync('git', ['-C', root, 'ls-tree', '--name-only', 'HEAD', '--', relative], { windowsHide: true });
        if (committed.stdout.trim() !== relative) throw new Error('uncommitted policy');
        const handle = await open(policyPath, 'r');
        try {
          const stat = await handle.stat();
          if (!stat.isFile() || stat.size > 16_384) throw new Error('policy size');
          const bytes = Buffer.alloc(16_385);
          const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
          if (bytesRead > 16_384) throw new Error('policy size');
          policy = RepositoryCompatibilityPolicySchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead))));
          safeExcludedFiles.push(relative);
        } finally { await handle.close(); }
      } catch { limitations.add('REPOSITORY_POLICY_INVALID_OR_UNCOMMITTED'); }
    }
  };
  const walk = async (directory: string, depth: number): Promise<void> => {
    if (depth > BOUNDS.depth) { limitations.add('DIRECTORY_DEPTH_LIMIT'); return; }
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch { limitations.add('DIRECTORY_UNREADABLE'); return; }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      if (++entriesSeen > BOUNDS.entries) { limitations.add('DIRECTORY_ENTRY_LIMIT'); return; }
      const absolute = path.join(directory, entry.name);
      const relative = path.relative(root, absolute).split(path.sep).join('/');
      if (entry.name === '.git' || entry.name === 'node_modules') { safeExcludedFiles.push(relative); continue; }
      if (EXCLUDED_DIRECTORIES.has(entry.name)) { limitations.add(`EXCLUDED_DIRECTORY_NOT_PROVEN_SAFE:${relative}`); continue; }
      if (relative === '.apiproof' && entry.isDirectory()) { await readRepositoryPolicy(absolute); continue; }
      if (entry.name.startsWith('.')) { limitations.add(`HIDDEN_PATH_NOT_ANALYZED:${relative}`); continue; }
      if (entry.isSymbolicLink()) { discoveredFiles.push(relative); limitations.add(`SYMLINK_NOT_FOLLOWED:${relative}`); continue; }
      if (entry.isDirectory()) { await walk(absolute, depth + 1); continue; }
      if (!entry.isFile()) { discoveredFiles.push(relative); limitations.add(`NON_REGULAR_PATH:${relative}`); continue; }
      discoveredFiles.push(relative);
      if (SAFE_NON_SOURCE.test(relative) || /(^|\/)(?:README|LICENSE|LICENCE|NOTICE|CHANGELOG)(?:\..*)?$/i.test(relative)) {
        safeExcludedFiles.push(relative);
        continue;
      }
      if (!DEPENDENCY_OR_SOURCE.test(relative) && path.extname(relative)) {
        limitations.add(`UNCLASSIFIED_FILE_TYPE:${relative}`);
        continue;
      }
      if (files.size >= BOUNDS.files) { limitations.add('FILE_COUNT_LIMIT'); return; }
      let handle;
      try {
        handle = await open(absolute, 'r');
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > BOUNDS.fileBytes || totalBytes + stat.size > BOUNDS.totalBytes) {
          limitations.add(`SOURCE_SIZE_LIMIT:${relative}`);
          continue;
        }
        const buffer = Buffer.alloc(BOUNDS.fileBytes + 1);
        let length = 0;
        while (length < buffer.length) {
          const result = await handle.read(buffer, length, buffer.length - length, null);
          if (!result.bytesRead) break;
          length += result.bytesRead;
        }
        if (length > BOUNDS.fileBytes || totalBytes + length > BOUNDS.totalBytes) {
          limitations.add(`SOURCE_SIZE_LIMIT:${relative}`);
          continue;
        }
        const content = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
        totalBytes += length;
        files.set(relative, content.replace(/\r\n?/g, '\n'));
      } catch { limitations.add(`SOURCE_UNREADABLE:${relative}`); }
      finally { await handle?.close(); }
    }
  };
  await walk(root, 0);
  return { root, commitSha, files, discoveredFiles: discoveredFiles.sort(), safeExcludedFiles: safeExcludedFiles.sort(), limitations: [...limitations].sort(), complete: limitations.size === 0, ...(policy ? { policy } : {}) };
}

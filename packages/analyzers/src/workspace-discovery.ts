import { createHash } from 'node:crypto';
import posixPath from 'node:path';
import { RepositoryWorkspaceSchema } from '@apiproof/shared';
import type { RepositoryWorkspace, SupportedLanguage, WorkspacePackage } from '@apiproof/shared';
import { sanitizeMemoryFiles, type MemorySnapshotInput } from './memory-files.js';

const MAX_DEPENDENCIES_PER_MANIFEST = 10_000;
const MAX_DIAGNOSTICS = 500;
const MAX_WORKSPACE_PACKAGES = 20_000;
const MAX_WORKSPACE_DEPENDENCIES = 50_000;

export type WorkspaceDiscoveryDiagnostic = {
  code: 'SNAPSHOT_INCOMPLETE' | 'MANIFEST_PARSE_FAILED' | 'MANIFEST_UNSUPPORTED' | 'MANIFEST_LIMIT' | 'DEPENDENCY_UNPARSED' | 'NO_SUPPORTED_MANIFESTS';
  message: string;
  file?: string;
};

export type RepositoryWorkspaceDiscovery = {
  status: 'COMPLETE' | 'INCOMPLETE';
  workspace: RepositoryWorkspace;
  diagnostics: WorkspaceDiscoveryDiagnostic[];
};

type Declaration = { section: string; range: string };
type Dependency = { name: string; declaredVersion: string | null; ecosystem: string; declarations: Declaration[]; workspacePackageId?: string };
type PackageDraft = {
  id: string;
  repositoryId: string;
  path: string;
  language: SupportedLanguage;
  manifestPaths: string[];
  dependencies: Dependency[];
  name?: string;
  ecosystem: 'npm' | 'go' | 'python';
  moduleName?: string;
  replacements?: { moduleName: string; moduleVersion?: string; targetPath?: string }[];
};

function dirname(path: string): string { const index = path.lastIndexOf('/'); return index < 0 ? '.' : path.slice(0, index) || '.'; }
function basename(path: string): string { return path.slice(path.lastIndexOf('/') + 1); }
function packageId(path: string, manifest: string): string { return `pkg_${createHash('sha256').update(`${path}\0${manifest}`).digest('hex').slice(0, 40)}`; }
function addDiagnostic(diagnostics: WorkspaceDiscoveryDiagnostic[], diagnostic: WorkspaceDiscoveryDiagnostic): void {
  if (diagnostics.length < MAX_DIAGNOSTICS) diagnostics.push(diagnostic);
}

function addDraft(drafts: PackageDraft[], draft: PackageDraft, diagnostics: WorkspaceDiscoveryDiagnostic[], file: string): void {
  if (drafts.length >= MAX_WORKSPACE_PACKAGES) {
    addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The repository exceeded the supported package-count limit.', file });
    return;
  }
  drafts.push(draft);
}

function addIndexValue<Key>(index: Map<Key, PackageDraft[]>, key: Key, draft: PackageDraft): void {
  const values = index.get(key);
  if (values) values.push(draft);
  else index.set(key, [draft]);
}

function parseJsonObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('MANIFEST_NOT_OBJECT');
  return parsed as Record<string, unknown>;
}

function npmPackage(path: string, text: string, repositoryId: string, diagnostics: WorkspaceDiscoveryDiagnostic[]): PackageDraft | undefined {
  try {
    const manifest = parseJsonObject(text);
    const name = typeof manifest.name === 'string' ? manifest.name : undefined;
    const dependencies: Dependency[] = [];
    for (const section of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
      const values = manifest[section];
      if (values === undefined) continue;
      if (!values || typeof values !== 'object' || Array.isArray(values)) throw new Error(`INVALID_${section.toUpperCase()}`);
      for (const [dependencyName, range] of Object.entries(values)) {
        if (typeof range !== 'string' || dependencyName.length > 200 || range.length > 200) {
          addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A dependency declaration exceeded supported syntax limits.', file: path });
          continue;
        }
        const existing = dependencies.find((dependency) => dependency.name === dependencyName);
        if (existing) {
          if (existing.declarations.length >= 20) {
            addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'A dependency exceeded the supported declaration count.', file: path });
            continue;
          }
          existing.declarations.push({ section, range });
          if (existing.declaredVersion !== range) existing.declaredVersion = null;
        } else if (dependencies.length < MAX_DEPENDENCIES_PER_MANIFEST) dependencies.push({ name: dependencyName, ecosystem: 'npm', declaredVersion: range, declarations: [{ section, range }] });
        else addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The npm package exceeded the supported dependency limit.', file: path });
      }
    }
    if (dependencies.length > MAX_DEPENDENCIES_PER_MANIFEST) throw new Error('MANIFEST_DEPENDENCY_LIMIT');
    return { id: packageId(dirname(path), path), repositoryId, path: dirname(path), language: 'javascript', manifestPaths: [path], dependencies, ...(name ? { name } : {}), ecosystem: 'npm' };
  } catch {
    addDiagnostic(diagnostics, { code: 'MANIFEST_PARSE_FAILED', message: 'The package manifest could not be parsed within the supported JSON contract.', file: path });
    return undefined;
  }
}

function goPackage(path: string, text: string, repositoryId: string, diagnostics: WorkspaceDiscoveryDiagnostic[]): PackageDraft | undefined {
  const moduleName = text.match(/^\s*module\s+(?:"([^"]+)"|(\S+))/m)?.slice(1).find(Boolean);
  if (!moduleName) {
    addDiagnostic(diagnostics, { code: 'MANIFEST_PARSE_FAILED', message: 'The Go module declaration is missing or unsupported.', file: path });
    return undefined;
  }
  const dependencies = new Map<string, Dependency>();
  let inRequireBlock = false;
  let inReplaceBlock = false;
  const replacements: { moduleName: string; moduleVersion?: string; targetPath?: string }[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/\s+\/\/.*$/, '').trim();
    if (!line || line.startsWith('//')) continue;
    if (/^replace\s*\($/.test(line)) { inReplaceBlock = true; continue; }
    if (inReplaceBlock && line === ')') { inReplaceBlock = false; continue; }
    if (inReplaceBlock || /^replace\s/.test(line)) {
      const replaceLine = inReplaceBlock ? line : line.replace(/^replace\s+/, '');
      const replacement = replaceLine.match(/^([^\s]+)(?:\s+(v[^\s]+))?\s+=>\s+(\S+)(?:\s+v[^\s]+)?$/);
      if (!replacement?.[1] || !replacement[3]) {
        addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Go module replacement uses unsupported syntax.', file: path });
      } else if (replacement[3].startsWith('.') || replacement[3].startsWith('/')) {
        const resolved = replacement[3].startsWith('/') ? '' : posixPath.posix.normalize(posixPath.posix.join(dirname(path), replacement[3]));
        if (!resolved || resolved === '..' || resolved.startsWith('../')) addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Go local replacement escapes the captured repository boundary.', file: path });
        else replacements.push({ moduleName: replacement[1], ...(replacement[2] ? { moduleVersion: replacement[2] } : {}), targetPath: resolved });
      } else {
        replacements.push({ moduleName: replacement[1], ...(replacement[2] ? { moduleVersion: replacement[2] } : {}) });
      }
      continue;
    }
    if (/^require\s*\($/.test(line)) { inRequireBlock = true; continue; }
    if (inRequireBlock && line === ')') { inRequireBlock = false; continue; }
    const match = inRequireBlock ? line.match(/^([^\s]+)\s+(v[^\s]+)$/) : line.match(/^require\s+([^\s]+)\s+(v[^\s]+)$/);
    if (!match?.[1] || !match[2]) {
      if (inRequireBlock || /^require\s/.test(line)) addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Go module requirement uses unsupported syntax.', file: path });
      continue;
    }
    if (dependencies.size < MAX_DEPENDENCIES_PER_MANIFEST || dependencies.has(match[1])) dependencies.set(match[1], { name: match[1], ecosystem: 'go', declaredVersion: match[2], declarations: [{ section: 'require', range: match[2] }] });
    else addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The Go module exceeded the supported dependency limit.', file: path });
  }
  if (inRequireBlock || inReplaceBlock) addDiagnostic(diagnostics, { code: 'MANIFEST_PARSE_FAILED', message: 'A Go module block was not closed before end of file.', file: path });
  return { id: packageId(dirname(path), path), repositoryId, path: dirname(path), language: 'go', manifestPaths: [path], dependencies: [...dependencies.values()], name: moduleName, moduleName, replacements, ecosystem: 'go' };
}

function pythonRequirement(line: string): { name: string; range: string } | undefined {
  const match = line.trim().match(/^([A-Za-z0-9_.-]+)(?:\[[A-Za-z0-9_,.-]+\])?\s*(.*?)(?:\s*;.*)?$/);
  if (!match?.[1]) return undefined;
  const range = (match[2] ?? '').trim();
  if (range && !/^(?:===|==|~=|!=|<=|>=|<|>)\s*[A-Za-z0-9*+_.!, <>=-]+$/.test(range)) return undefined;
  return { name: match[1], range };
}

function pythonPackage(path: string, files: ReadonlyMap<string, string>, repositoryId: string, diagnostics: WorkspaceDiscoveryDiagnostic[]): PackageDraft | undefined {
  const directory = dirname(path);
  const allManifestPaths = [...files.keys()].filter((file) => dirname(file) === directory && (/^requirements(?:-[^/]+)?\.txt$/i.test(basename(file)) || basename(file) === 'pyproject.toml')).sort();
  if (allManifestPaths.length > 100) addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The Python package exceeded the supported manifest count.', ...(allManifestPaths[100] ? { file: allManifestPaths[100] } : {}) });
  const manifestPaths = allManifestPaths.slice(0, 100);
  const dependencies = new Map<string, Dependency>();
  let name: string | undefined;
  for (const manifestPath of manifestPaths) {
    const content = files.get(manifestPath) ?? '';
    if (basename(manifestPath) === 'requirements.txt' || /^requirements-/i.test(basename(manifestPath))) {
      for (const rawLine of content.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        if (/^(?:--index-url|--extra-index-url|--find-links|--trusted-host)\b/.test(line)) continue;
        if (/^(?:-r|-c|--requirement|--constraint|--editable|-e)\b/.test(line)) {
          addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'Nested, editable, or constraint requirements are not resolved by this package inventory.', file: manifestPath });
          continue;
        }
        const requirement = pythonRequirement(line);
        if (!requirement) {
          addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A requirements declaration uses unsupported syntax.', file: manifestPath });
          continue;
        }
        const existing = dependencies.get(requirement.name.toLowerCase());
        const declaration = { section: basename(manifestPath), range: requirement.range };
        if (existing) {
          if (existing.declarations.length >= 20) {
            addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'A Python dependency exceeded the supported declaration count.', file: manifestPath });
            continue;
          }
          existing.declarations.push(declaration);
          if (existing.declaredVersion !== requirement.range) existing.declaredVersion = null;
        } else if (dependencies.size < MAX_DEPENDENCIES_PER_MANIFEST) dependencies.set(requirement.name.toLowerCase(), { name: requirement.name, ecosystem: 'python', declaredVersion: requirement.range || null, declarations: [declaration] });
        else addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The Python package exceeded the supported dependency limit.', file: manifestPath });
      }
      continue;
    }
    const parsed = parsePyproject(content, manifestPath, diagnostics);
    if (parsed.name) name = parsed.name;
    for (const dependency of parsed.dependencies) {
      const existing = dependencies.get(dependency.name.toLowerCase());
      if (existing) {
        if (existing.declarations.length >= 20) {
          addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'A Python dependency exceeded the supported declaration count.', file: manifestPath });
          continue;
        }
        existing.declarations.push({ section: dependency.section, range: dependency.range });
        if (existing.declaredVersion !== dependency.range) existing.declaredVersion = null;
      } else if (dependencies.size < MAX_DEPENDENCIES_PER_MANIFEST) dependencies.set(dependency.name.toLowerCase(), { name: dependency.name, ecosystem: 'python', declaredVersion: dependency.range || null, declarations: [{ section: dependency.section, range: dependency.range }] });
      else addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The Python package exceeded the supported dependency limit.', file: manifestPath });
    }
  }
  const primaryManifest = manifestPaths[0];
  if (!primaryManifest) return undefined;
  if (dependencies.size > MAX_DEPENDENCIES_PER_MANIFEST) addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The Python package exceeded the supported dependency limit.', file: primaryManifest });
  return { id: packageId(directory, 'python'), repositoryId, path: directory, language: 'python', manifestPaths, dependencies: [...dependencies.values()].sort((a, b) => a.name.localeCompare(b.name, 'en')), ...(name ? { name } : {}), ecosystem: 'python' };
}

function parsePyproject(text: string, file: string, diagnostics: WorkspaceDiscoveryDiagnostic[]): { name?: string; dependencies: { name: string; range: string; section: string }[] } {
  const dependencies: { name: string; range: string; section: string }[] = [];
  let section = '';
  let arraySection: string | undefined;
  let name: string | undefined;
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = (lines[index] ?? '').trim();
    const header = line.match(/^\[([^\]]+)]$/);
    if (header?.[1]) { section = header[1]; arraySection = undefined; continue; }
    if (section === 'project' && line.startsWith('name')) {
      const parsedName = line.match(/^name\s*=\s*["']([^"']+)["']/)?.[1];
      if (parsedName) name = parsedName;
    }
    if ((section === 'project' && /^dynamic\s*=/.test(line)) || section === 'dependency-groups') {
      addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'Dynamic or dependency-group metadata is not fully represented in the package inventory.', file });
    }
    if ((section === 'project' || section === 'project.optional-dependencies') && /^(?:dependencies|[A-Za-z0-9_.-]+)\s*=\s*\[/.test(line)) {
      const key = line.split('=', 1)[0]?.trim() ?? 'dependencies';
      arraySection = `${section}.${key}`;
      const first = line.slice(line.indexOf('[') + 1);
      collectPythonArray(first, dependencies, arraySection, file, diagnostics);
      if (first.includes(']')) arraySection = undefined;
      continue;
    }
    if (arraySection) {
      collectPythonArray(line, dependencies, arraySection, file, diagnostics);
      if (line.includes(']')) arraySection = undefined;
      continue;
    }
    if (section.startsWith('tool.poetry.') && section.endsWith('.dependencies')) {
      const match = line.match(/^([A-Za-z0-9_.-]+)\s*=\s*["']([^"']*)["']/);
      if (match?.[1] && match[1].toLowerCase() !== 'python') dependencies.push({ name: match[1], range: match[2] ?? '', section, });
      else if (line.includes('=') && !line.startsWith('#') && !/^python\s*=/.test(line)) addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Poetry dependency declaration uses unsupported TOML syntax.', file });
    }
  }
  if (arraySection) addDiagnostic(diagnostics, { code: 'MANIFEST_PARSE_FAILED', message: 'A Python dependency array was not closed before end of file.', file });
  return { ...(name ? { name } : {}), dependencies };
}

function collectPythonArray(text: string, dependencies: { name: string; range: string; section: string }[], section: string, file: string, diagnostics: WorkspaceDiscoveryDiagnostic[]): void {
  const quotedValues = [...text.matchAll(/(["'])(.*?)\1/g)].map((match) => match[2] ?? '');
  const remainder = text.replace(/(["'])(.*?)\1/g, '').replace(/\[|\]|,|\s/g, '');
  for (const quoted of quotedValues) {
    const requirement = pythonRequirement(quoted);
    if (requirement) dependencies.push({ ...requirement, section });
    else addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Python project dependency uses unsupported TOML or PEP 508 syntax.', file });
  }
  if (remainder && !remainder.startsWith('#')) addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Python dependency array contains unsupported TOML syntax.', file });
}

function npmPackageLanguages(files: ReadonlyMap<string, string>, packageDirectories: Set<string>): Map<string, SupportedLanguage> {
  const languages = new Map<string, SupportedLanguage>();
  for (const file of files.keys()) {
    const language = /\.(?:ts|tsx|mts|cts)$/i.test(file) ? 'typescript'
      : /\.(?:js|jsx|mjs|cjs)$/i.test(file) ? 'javascript' : undefined;
    if (!language) continue;
    let directory = dirname(file);
    while (true) {
      if (packageDirectories.has(directory)) {
        const existing = languages.get(directory);
        if (!existing || language === 'typescript') languages.set(directory, language);
        break;
      }
      if (directory === '.') break;
      directory = dirname(directory);
    }
  }
  return languages;
}

/**
 * Builds a deterministic, bounded package map from already captured source files.
 * It parses manifests only; it never resolves packages or executes repository scripts.
 */
export function discoverRepositoryWorkspace(input: {
  repositoryId: string;
  workspaceId: string;
  files: MemorySnapshotInput;
  snapshotComplete: boolean;
}): RepositoryWorkspaceDiscovery {
  const sanitized = sanitizeMemoryFiles(input.files);
  const diagnostics: WorkspaceDiscoveryDiagnostic[] = sanitized.diagnostics.map((entry) => ({
    code: 'MANIFEST_LIMIT', message: entry.message, ...(entry.file ? { file: entry.file } : {}),
  }));
  if (!input.snapshotComplete) addDiagnostic(diagnostics, { code: 'SNAPSHOT_INCOMPLETE', message: 'The caller did not prove that the captured repository file scope is complete.' });
  const files = sanitized.files;
  for (const file of [...files.keys()]) {
    if (file.split('/').includes('.')) {
      files.delete(file);
      addDiagnostic(diagnostics, { code: 'MANIFEST_UNSUPPORTED', message: 'Dot-segment paths are excluded to avoid ambiguous repository file identity.', file });
    }
  }
  const drafts: PackageDraft[] = [];
  const paths = [...files.keys()].sort((a, b) => a.localeCompare(b, 'en'));
  const requirementDirectories = new Set(paths.filter((file) => /^requirements(?:-[^/]+)?\.txt$/i.test(basename(file))).map(dirname));
  const unsupportedManifest = /(?:^|\/)(?:pom\.xml|build\.gradle(?:\.kts)?|Cargo\.toml|Gemfile|Pipfile|setup\.cfg|setup\.py|requirements(?:[^/]*)\.in)$/i;
  for (const path of paths) {
    if (unsupportedManifest.test(path)) addDiagnostic(diagnostics, { code: 'MANIFEST_UNSUPPORTED', message: 'This manifest format is not currently supported for package-map completeness.', file: path });
    if (basename(path) === 'package.json') {
      const draft = npmPackage(path, files.get(path) ?? '', input.repositoryId, diagnostics);
      if (draft) addDraft(drafts, draft, diagnostics, path);
    } else if (basename(path) === 'go.mod') {
      const draft = goPackage(path, files.get(path) ?? '', input.repositoryId, diagnostics);
      if (draft) addDraft(drafts, draft, diagnostics, path);
    } else if (basename(path) === 'pyproject.toml' || /^requirements(?:-[^/]+)?\.txt$/i.test(basename(path))) {
      if (basename(path) === 'pyproject.toml' || requirementDirectories.has(dirname(path))) {
        if (!drafts.some((draft) => draft.ecosystem === 'python' && draft.path === dirname(path))) {
          const draft = pythonPackage(path, files, input.repositoryId, diagnostics);
          if (draft) addDraft(drafts, draft, diagnostics, path);
        }
      }
    }
    if (diagnostics.length >= MAX_DIAGNOSTICS) break;
  }
  if (drafts.length === 0) addDiagnostic(diagnostics, { code: 'NO_SUPPORTED_MANIFESTS', message: 'No supported package manifest was discovered in the captured repository files.' });

  const sourceLanguages = npmPackageLanguages(files, new Set(drafts.filter((draft) => draft.ecosystem === 'npm').map((draft) => draft.path)));
  for (const draft of drafts) if (draft.ecosystem === 'npm') draft.language = sourceLanguages.get(draft.path) ?? 'javascript';
  const npmByName = new Map<string, PackageDraft[]>();
  const goByModule = new Map<string, PackageDraft[]>();
  const goByPath = new Map<string, PackageDraft[]>();
  for (const draft of drafts) {
    if (draft.ecosystem === 'npm' && draft.name) addIndexValue(npmByName, draft.name, draft);
    if (draft.ecosystem === 'go') {
      addIndexValue(goByPath, draft.path, draft);
      if (draft.moduleName) addIndexValue(goByModule, draft.moduleName, draft);
    }
  }
  let remainingDependencies = MAX_WORKSPACE_DEPENDENCIES;
  for (const draft of drafts) {
    if (draft.dependencies.length > remainingDependencies) {
      draft.dependencies = draft.dependencies.slice(0, remainingDependencies);
      addDiagnostic(diagnostics, { code: 'MANIFEST_LIMIT', message: 'The repository exceeded the supported total dependency-evidence limit.', ...(draft.manifestPaths[0] ? { file: draft.manifestPaths[0] } : {}) });
    }
    remainingDependencies = Math.max(0, remainingDependencies - draft.dependencies.length);
  }
  for (const draft of drafts) for (const dependency of draft.dependencies) {
    const matchingReplacements = draft.replacements?.filter((replacement) => replacement.moduleName === dependency.name) ?? [];
    const exactReplacements = matchingReplacements.filter((replacement) => replacement.moduleVersion === dependency.declaredVersion);
    const applicableReplacements = exactReplacements.length > 0 ? exactReplacements : matchingReplacements.filter((replacement) => !replacement.moduleVersion);
    const localReplacement = applicableReplacements.length === 1 ? applicableReplacements[0] : undefined;
    if (applicableReplacements.length > 1) addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Go module dependency has ambiguous local replacement rules; no edge was inferred.', ...(draft.manifestPaths[0] ? { file: draft.manifestPaths[0] } : {}) });
    const goCandidates = applicableReplacements.length > 0
      ? localReplacement?.targetPath ? goByPath.get(localReplacement.targetPath) ?? [] : []
      : goByModule.get(dependency.name) ?? [];
    const candidates = dependency.ecosystem === 'npm' && dependency.declarations.some((declaration) => declaration.range.startsWith('workspace:'))
      ? npmByName.get(dependency.name) ?? []
      : dependency.ecosystem === 'go' ? goCandidates : [];
    if (dependency.ecosystem === 'npm' && dependency.declarations.some((declaration) => declaration.range.startsWith('workspace:')) && candidates.length === 0) {
      addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A declared npm workspace dependency has no discovered package target.', ...(draft.manifestPaths[0] ? { file: draft.manifestPaths[0] } : {}) });
    }
    if (dependency.ecosystem === 'go' && localReplacement?.targetPath && candidates.length === 0) {
      addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A Go local replacement target has no discovered module manifest.', ...(draft.manifestPaths[0] ? { file: draft.manifestPaths[0] } : {}) });
    }
    if (candidates.length > 1) addDiagnostic(diagnostics, { code: 'DEPENDENCY_UNPARSED', message: 'A local dependency name resolves to multiple package manifests; no edge was inferred.', ...(draft.manifestPaths[0] ? { file: draft.manifestPaths[0] } : {}) });
    const target = candidates.length === 1 ? candidates[0] : undefined;
    if (target && target.id !== draft.id) dependency.workspacePackageId = target.id;
  }

  const packages: WorkspacePackage[] = drafts.map(({ ecosystem: _ecosystem, moduleName: _moduleName, replacements: _replacements, ...pkg }) => ({
    ...pkg,
    dependencies: pkg.dependencies.sort((a, b) => a.name.localeCompare(b.name, 'en')).map((dependency) => ({
      ...dependency,
      declarations: dependency.declarations.sort((a, b) => a.section.localeCompare(b.section, 'en') || a.range.localeCompare(b.range, 'en')),
    })),
  })).sort((a, b) => a.path.localeCompare(b.path, 'en') || a.id.localeCompare(b.id, 'en'));
  const workspace = RepositoryWorkspaceSchema.parse({ repositoryId: input.repositoryId, workspaceId: input.workspaceId, packages });
  return { status: diagnostics.length === 0 ? 'COMPLETE' : 'INCOMPLETE', workspace, diagnostics };
}

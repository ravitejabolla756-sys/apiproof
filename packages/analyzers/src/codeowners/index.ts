import { compilePattern, matchesPath, splitRepositoryPath } from './pattern.js';
import type { CodeownersPattern } from './pattern.js';

export const CODEOWNERS_LOCATIONS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'] as const;
export type CodeownersLocation = typeof CODEOWNERS_LOCATIONS[number];

export const CODEOWNERS_LIMITS = Object.freeze({
  maxBytes: 256 * 1024,
  maxLines: 2_000,
  maxLineLength: 2_048,
  maxOwnersPerRule: 16,
  maxMatchOperations: 500_000,
});

type Diagnostic = { readonly line: number; readonly code: 'invalid_pattern' | 'invalid_owner' };
type Rule = { readonly pattern: CodeownersPattern; readonly owners: readonly string[]; readonly line: number };

export type ParsedCodeowners =
  | { readonly status: 'parsed'; readonly rules: readonly Rule[]; readonly diagnostics: readonly Diagnostic[] }
  | { readonly status: 'missing' | 'limit_exceeded' };

export type CodeownersMatch =
  | { readonly status: 'matched'; readonly owners: readonly string[]; readonly line: number }
  | { readonly status: 'missing' | 'unowned' | 'invalid_path' | 'limit_exceeded' };

const HANDLE = /^@[a-z0-9][a-z0-9-]{0,38}(?:\/[a-z0-9][a-z0-9_-]{0,99})?$/i;
const EMAIL = /^[a-z0-9._%+-]{1,64}@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const MATCH_BUDGET_EXCEEDED = Symbol('CODEOWNERS_MATCH_BUDGET_EXCEEDED');

/** Prefer the first present file, even if it is empty or exceeds this parser's limits. */
export function selectCodeownersLocation(locations: ReadonlySet<string>): CodeownersLocation | null {
  return CODEOWNERS_LOCATIONS.find((location) => locations.has(location)) ?? null;
}

/** Repository ownership is display evidence. This parser performs no identity resolution. */
export function parseCodeowners(contents: string | null | undefined): ParsedCodeowners {
  if (contents == null) return { status: 'missing' };
  if (contents.length > CODEOWNERS_LIMITS.maxBytes || Buffer.byteLength(contents, 'utf8') > CODEOWNERS_LIMITS.maxBytes) {
    return { status: 'limit_exceeded' };
  }
  const lines = contents.replace(/^\uFEFF/, '').split(/\r?\n/);
  if (lines.at(-1) === '') lines.pop();
  if (lines.length > CODEOWNERS_LIMITS.maxLines) return { status: 'limit_exceeded' };

  const rules: Rule[] = [];
  const diagnostics: Diagnostic[] = [];
  for (const [index, rawLine] of lines.entries()) {
    if (rawLine.length > CODEOWNERS_LIMITS.maxLineLength) return { status: 'limit_exceeded' };
    const [first, ...fields] = rawLine.match(/(?:\\ |[^ \t])+/g) ?? [];
    if (!first || first.startsWith('#')) continue;

    const line = index + 1;
    const pattern = compilePattern(first.replace(/\\ /g, ' '));
    if (!pattern) {
      diagnostics.push({ line, code: 'invalid_pattern' });
      continue;
    }
    const commentStart = fields.findIndex((field) => field.startsWith('#'));
    const owners = commentStart === -1 ? fields : fields.slice(0, commentStart);
    if (owners.length > CODEOWNERS_LIMITS.maxOwnersPerRule) return { status: 'limit_exceeded' };
    if (owners.some((owner) => owner.length > 254 || !(HANDLE.test(owner) || EMAIL.test(owner)))) {
      diagnostics.push({ line, code: 'invalid_owner' });
      continue;
    }
    const seen = new Set<string>();
    const uniqueOwners = owners.filter((owner) => {
      const key = owner.toLowerCase();
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    rules.push({ pattern, owners: uniqueOwners, line });
  }

  return { status: 'parsed', rules, diagnostics };
}

export function findCodeownersForPath(parsed: ParsedCodeowners, repositoryPath: string): CodeownersMatch {
  const path = splitRepositoryPath(repositoryPath);
  if (!path) return { status: 'invalid_path' };
  if (parsed.status !== 'parsed') return { status: parsed.status };
  let remaining = CODEOWNERS_LIMITS.maxMatchOperations;
  const spend = () => {
    if (--remaining < 0) throw MATCH_BUDGET_EXCEEDED;
  };
  try {
    for (let index = parsed.rules.length - 1; index >= 0; index--) {
      const rule = parsed.rules[index]!;
      if (matchesPath(rule.pattern, path, spend)) return { status: 'matched', owners: [...rule.owners], line: rule.line };
    }
    return { status: 'unowned' };
  } catch (error) {
    if (error === MATCH_BUDGET_EXCEEDED) return { status: 'limit_exceeded' };
    throw error;
  }
}

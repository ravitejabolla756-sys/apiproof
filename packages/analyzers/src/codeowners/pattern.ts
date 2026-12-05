const MAX_PATTERN_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;
const MAX_SEGMENTS = 64;
// These ranges are deliberately explicit: repository paths are untrusted.
// eslint-disable-next-line no-control-regex
const UNSAFE_CHARACTERS = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\\]/u;

export interface CodeownersPattern {
  readonly segments: readonly string[];
  readonly matchAtAnyDepth: boolean;
  readonly directoryOnly: boolean;
  readonly includeDescendants: boolean;
}

function validSegments(segments: readonly string[]): boolean {
  return segments.length <= MAX_SEGMENTS && segments.every((part) => part !== '' && part !== '.' && part !== '..');
}

export function splitRepositoryPath(path: string): string[] | null {
  if (path.length > MAX_PATH_LENGTH || UNSAFE_CHARACTERS.test(path) || /^[a-z]:/i.test(path)) return null;
  const segments = path.split('/');
  return validSegments(segments) ? segments : null;
}

export function compilePattern(pattern: string): CodeownersPattern | null {
  if (pattern.length > MAX_PATTERN_LENGTH || UNSAFE_CHARACTERS.test(pattern) || pattern.startsWith('!')
      || pattern.includes('[') || pattern.includes(']') || /^[a-z]:/i.test(pattern)) return null;
  const rooted = pattern.startsWith('/');
  const directoryOnly = pattern.endsWith('/');
  const segments = pattern.slice(rooted ? 1 : 0, directoryOnly ? -1 : undefined).split('/');
  if (!validSegments(segments)) return null;

  return {
    segments,
    matchAtAnyDepth: !rooted && segments.length === 1,
    directoryOnly,
    includeDescendants: directoryOnly || !/[*?]/.test(segments.at(-1) ?? ''),
  };
}

/** Glob matching inside a path segment. Each retry extends the last star by one character. */
function matchesSegment(pattern: string, name: string, spend: () => void): boolean {
  let part = 0;
  let character = 0;
  let star = -1;
  let retry = 0;
  while (character < name.length) {
    spend();
    if (pattern[part] === '*') {
      star = part++;
      retry = character;
    } else if (pattern[part] === '?' || pattern[part] === name[character]) {
      part++;
      character++;
    } else if (star >= 0) {
      part = star + 1;
      character = ++retry;
    } else {
      return false;
    }
  }
  while (pattern[part] === '*') part++;
  return part === pattern.length;
}

export function matchesPath(rule: CodeownersPattern, path: readonly string[], spend: () => void): boolean {
  const hasRoomForFile = (end: number) => rule.directoryOnly ? end < path.length : rule.includeDescendants || end === path.length;
  if (rule.matchAtAnyDepth) {
    const segment = rule.segments[0]!;
    return path.some((name, index) => {
      spend();
      return hasRoomForFile(index + 1) && matchesSegment(segment, name, spend);
    });
  }

  // positions[i] means the previous pattern segments matched exactly i path segments.
  let positions = new Set([0]);
  for (const [index, segment] of rule.segments.entries()) {
    const next = new Set<number>();
    for (let position = 0; position <= path.length; position++) {
      spend();
      if (segment === '**') {
        // A terminal /** matches descendants, so it must consume at least one segment.
        if ((index < rule.segments.length - 1 && positions.has(position))
            || (position > 0 && (positions.has(position - 1) || next.has(position - 1)))) next.add(position);
      } else {
        const name = path[position];
        if (name !== undefined && positions.has(position) && matchesSegment(segment, name, spend)) next.add(position + 1);
      }
    }
    if (!next.size) return false;
    positions = next;
  }
  return [...positions].some(hasRoomForFile);
}

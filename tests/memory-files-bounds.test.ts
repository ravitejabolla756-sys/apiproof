import { describe, expect, it } from 'vitest';
import { MEMORY_SNAPSHOT_LIMITS, sanitizeMemoryFiles } from '../packages/analyzers/src/memory-files.js';

describe('memory snapshot input and diagnostic bounds', () => {
  it('limits inspected entries and diagnostic volume for hostile path maps', () => {
    const files = new Map(Array.from({ length: MEMORY_SNAPSHOT_LIMITS.inputEntries + 2_000 }, (_, index) => [`../escape-${index}`, 'content']));
    const result = sanitizeMemoryFiles(files);

    expect(result.files.size).toBe(0);
    expect(result.diagnostics).toHaveLength(MEMORY_SNAPSHOT_LIMITS.diagnostics);
    expect(result.diagnostics.at(-1)?.code).toBe('DIAGNOSTICS_TRUNCATED');
  });
});

import type { CandidatePatch } from '@apiproof/shared';
import type { PatchGenerationInput } from './context.js';
import { DeterministicPatchGenerator, LLMPatchGenerator, type StructuredPatchModel } from './generator.js';

export type MigrationPatchMode = 'deterministic' | 'ai-assisted';

export interface MigrationPatchAdapterOptions {
  /** Deterministic mode is the only default and the only production mode. */
  readonly mode?: MigrationPatchMode;
  /** An explicitly injected, already-sanitized model adapter. */
  readonly model?: StructuredPatchModel;
}

/**
 * Single generation boundary for Phase 2. AI assistance can propose edits
 * only against the same authorized AST targets as deterministic generation;
 * it never supplies compatibility authority or an unrestricted file writer.
 */
export class MigrationPatchAdapter {
  private readonly mode: MigrationPatchMode;
  private readonly deterministic = new DeterministicPatchGenerator();
  private readonly assisted: LLMPatchGenerator;

  constructor(options: MigrationPatchAdapterOptions = {}) {
    this.mode = options.mode ?? 'deterministic';
    this.assisted = new LLMPatchGenerator(options.model);
  }

  async generate(input: PatchGenerationInput): Promise<CandidatePatch> {
    if (this.mode === 'deterministic') return this.deterministic.generate(input);
    return this.assisted.generate(input);
  }
}

export function createMigrationPatchAdapter(options: MigrationPatchAdapterOptions = {}): MigrationPatchAdapter {
  return new MigrationPatchAdapter(options);
}

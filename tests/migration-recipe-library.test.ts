import { describe, expect, it } from 'vitest';
import {
  buildMigrationRecipe,
  resolveMigrationRecipe,
  type MigrationRecipeLibrary,
} from '@apiproof/shared';
import { createMigrationPatchAdapter } from '@apiproof/core';
import { loadVerifiedMigrationRecipeLibrary } from '../apps/web/src/lib/server/migration-recipe-library.js';

const digest = 'a'.repeat(64);

describe('versioned migration recipe library', () => {
  it('loads only reviewed digest-bound recipes from the checked-in registry', () => {
    const library = loadVerifiedMigrationRecipeLibrary(process.cwd());
    expect(library.schemaVersion).toBe('1.0');
    expect(Object.keys(library.recipes).length).toBeGreaterThan(0);
    const recipe = library.recipes['migration/twilio/twilio-studio-engagements-endpoint-deprecated/v1'];
    expect(recipe?.changeId).toBe('twilio-studio-engagements-endpoint-deprecated');
    expect(recipe?.requiresHumanReview).toBe(true);
    expect(recipe?.preconditions.requireExactImpact).toBe(true);
    expect(recipe?.adapters[0]?.adapterId).toBe('ecma-deterministic-ast-v1');
  });

  it('binds resolution to provider, change and exact catalog digest', () => {
    const recipe = buildMigrationRecipe({
      providerId: 'openai', changeId: 'fixture-change', changeDigest: digest,
      transformation: { kind: 'string-literal-rename', from: 'old', to: 'new', preserveArguments: true },
      supportedLanguages: ['typescript', 'typescript'], sources: ['https://example.com/change', 'https://example.com/change'],
      limitations: ['Direct literals only.'],
    });
    const library: MigrationRecipeLibrary = { schemaVersion: '1.0', recipes: { [recipe.recipeId]: recipe } };
    expect(resolveMigrationRecipe(library, 'openai', 'fixture-change', digest)?.recipeId).toBe('migration/openai/fixture-change/v1');
    expect(resolveMigrationRecipe(library, 'openai', 'fixture-change', 'b'.repeat(64))).toBeUndefined();
    expect(recipe.supportedLanguages).toEqual(['typescript']);
    expect(recipe.adapters).toEqual([{ language: 'typescript', adapterId: 'ecma-deterministic-ast-v1' }]);
    expect(recipe.sources).toEqual(['https://example.com/change']);
  });

  it('accepts stable parser-generated change IDs while keeping recipe paths constrained', () => {
    const changeId = 'firebase_change_0123456789abcdef01234567';
    const recipe = buildMigrationRecipe({
      providerId: 'firebase', changeId, changeDigest: digest,
      transformation: { kind: 'member-rename', from: 'database', to: 'firestore', receiver: 'firebase', preserveArguments: true },
      supportedLanguages: ['typescript'], sources: ['https://firebase.google.com/support/release-notes/js'],
      limitations: ['Direct member calls only.'],
    });
    const library: MigrationRecipeLibrary = { schemaVersion: '1.0', recipes: { [recipe.recipeId]: recipe } };
    expect(recipe.recipeId).toBe(`migration/firebase/${changeId}/v1`);
    expect(resolveMigrationRecipe(library, 'firebase', changeId, digest)).toEqual(recipe);
    expect(() => buildMigrationRecipe({
      providerId: 'firebase', changeId: '../unsafe', changeDigest: digest,
      transformation: { kind: 'member-rename', from: 'database', to: 'firestore', receiver: 'firebase', preserveArguments: true },
      supportedLanguages: ['typescript'], sources: ['https://firebase.google.com/support/release-notes/js'],
      limitations: ['Direct member calls only.'],
    })).toThrow();
  });

  it('preserves underscore-bearing catalog change IDs in the versioned recipe identity', () => {
    const recipe = buildMigrationRecipe({
      providerId: 'firebase', changeId: 'firebase_admin-app-check-enforced', changeDigest: digest,
      transformation: { kind: 'member-rename', from: 'database', to: 'firestore', receiver: 'firebase', preserveArguments: true },
      supportedLanguages: ['javascript'], sources: ['https://example.com/firebase'],
      limitations: ['Direct member calls only.'],
    });
    expect(recipe.recipeId).toBe('migration/firebase/firebase_admin-app-check-enforced/v1');
    const library: MigrationRecipeLibrary = { schemaVersion: '1.0', recipes: { [recipe.recipeId]: recipe } };
    expect(resolveMigrationRecipe(library, 'firebase', recipe.changeId, digest)).toEqual(recipe);
  });
});

describe('migration patch adapter', () => {
  const input = {
    plan: { changeId: 'fixture-change', evidence: [] }, planDigest: digest, changeDigest: digest, rulesDigest: digest,
    repositoryId: 'repo', runId: 'run', workspace: 'isolated', sourceDigests: {}, targets: [], snippets: [], instructions: null, warnings: [], supported: true,
  } as never;
  const unsupportedInput = {
    plan: { changeId: 'fixture-change', evidence: [] }, planDigest: digest, changeDigest: digest, rulesDigest: digest,
    repositoryId: 'repo', runId: 'run', workspace: 'isolated', sourceDigests: {}, targets: [], snippets: [], instructions: null, warnings: [], supported: false,
  } as never;

  it('defaults to deterministic generation and never invokes a model', async () => {
    const adapter = createMigrationPatchAdapter({ mode: 'deterministic', model: { modelId: 'must-not-run', usesAI: true, generate: async () => { throw new Error('MODEL_INVOKED'); } } });
    const patch = await adapter.generate(unsupportedInput);
    expect(patch.status).toBe('PATCH_INSUFFICIENT_EVIDENCE');
    expect(patch.generatedBy.aiUsed).toBe(false);
  });

  it('keeps AI assistance explicit and fail-closed when no model is supplied', async () => {
    const patch = await createMigrationPatchAdapter({ mode: 'ai-assisted' }).generate(input);
    expect(patch.status).toBe('PATCH_GENERATION_FAILED');
    expect(patch.generatedBy.aiUsed).toBe(false);
    expect(patch.warnings).toContain('MODEL_UNAVAILABLE');
  });
});

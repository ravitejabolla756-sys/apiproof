import { z } from 'zod';
import { Digest, PatchTransformationSchema } from './patching.js';

/**
 * A recipe is the immutable handoff between compatibility evidence and the
 * deterministic patch engine. It is intentionally versioned independently of
 * the provider change catalog so a recipe can evolve without silently
 * changing the meaning of an existing migration.
 */
export const MigrationRecipeSchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  recipeId: z.string().regex(/^migration\/[a-z0-9-]+\/[a-z0-9_-]+\/v[0-9]+$/),
  providerId: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  changeId: z.string().regex(/^[a-z0-9_-]+$/),
  changeDigest: Digest,
  transformation: PatchTransformationSchema,
  supportedLanguages: z.array(z.enum(['typescript', 'javascript'])).min(1),
  adapters: z.array(z.strictObject({
    language: z.enum(['typescript', 'javascript']),
    adapterId: z.literal('ecma-deterministic-ast-v1'),
  })).min(1),
  preconditions: z.strictObject({
    requireReviewedChange: z.literal(true),
    requireExactImpact: z.literal(true),
    requireStaticUsage: z.literal(true),
  }),
  sources: z.array(z.url()).min(1),
  limitations: z.array(z.string().min(1).max(2_000)).min(1),
  requiresHumanReview: z.literal(true),
});
export type MigrationRecipe = z.infer<typeof MigrationRecipeSchema>;

export const MigrationRecipeLibrarySchema = z.strictObject({
  schemaVersion: z.literal('1.0'),
  recipes: z.record(z.string(), MigrationRecipeSchema),
});
export type MigrationRecipeLibrary = z.infer<typeof MigrationRecipeLibrarySchema>;

/** Build a stable recipe from a digest-bound, reviewed patch rule. */
export function buildMigrationRecipe(input: {
  providerId: string;
  changeId: string;
  changeDigest: string;
  transformation: unknown;
  supportedLanguages: readonly ('typescript' | 'javascript')[];
  adapters?: readonly { language: 'typescript' | 'javascript'; adapterId: 'ecma-deterministic-ast-v1' }[];
  sources: readonly string[];
  limitations: readonly string[];
}): MigrationRecipe {
  return MigrationRecipeSchema.parse({
    schemaVersion: '1.0',
    recipeId: `migration/${input.providerId}/${input.changeId}/v1`,
    providerId: input.providerId,
    changeId: input.changeId,
    changeDigest: input.changeDigest,
    transformation: input.transformation,
    supportedLanguages: [...new Set(input.supportedLanguages)],
    adapters: input.adapters ? [...input.adapters] : [...new Set(input.supportedLanguages)].map((language) => ({ language, adapterId: 'ecma-deterministic-ast-v1' as const })),
    preconditions: { requireReviewedChange: true, requireExactImpact: true, requireStaticUsage: true },
    sources: [...new Set(input.sources)],
    limitations: [...input.limitations],
    requiresHumanReview: true,
  });
}

/** Resolve only an exact recipe identity; stale recipes fail closed. */
export function resolveMigrationRecipe(
  libraryInput: unknown,
  providerId: string,
  changeId: string,
  changeDigest: string,
): MigrationRecipe | undefined {
  const library = MigrationRecipeLibrarySchema.parse(libraryInput);
  const recipe = library.recipes[`migration/${providerId}/${changeId}/v1`];
  if (!recipe || recipe.providerId !== providerId || recipe.changeId !== changeId || recipe.changeDigest !== changeDigest) return undefined;
  return recipe;
}

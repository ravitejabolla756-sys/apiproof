import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  buildMigrationRecipe,
  MigrationRecipeLibrarySchema,
  resolveMigrationRecipe,
  type MigrationRecipe,
  type MigrationRecipeLibrary,
  PatchRuleRegistrySchema,
  RegistryChangeSchema,
} from '@apiproof/shared';
import { MIGRATION_TEMPLATE_COVERAGE } from '@apiproof/providers';

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function findRepositoryRoot(startDirectory: string): string | undefined {
  let current = path.resolve(startDirectory);
  for (let depth = 0; depth < 8; depth += 1) {
    if (existsSync(path.join(current, 'registry', 'patches', 'transformations.json'))) return current;
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return undefined;
}

/**
 * Loads only reviewed, digest-bound recipes from the checked-in registry.
 * Missing, malformed, stale, or review-only records are omitted rather than
 * being guessed from migration prose.
 */
export function loadVerifiedMigrationRecipeLibrary(repositoryRoot: string): MigrationRecipeLibrary {
  const root = findRepositoryRoot(repositoryRoot);
  if (!root) return { schemaVersion: '1.0', recipes: {} };
  try {
    const changesRoot = path.join(root, 'registry');
    const rules = PatchRuleRegistrySchema.parse(JSON.parse(readFileSync(path.join(root, 'registry', 'patches', 'transformations.json'), 'utf8')));
    const recipes: Record<string, MigrationRecipe> = {};
    for (const entry of MIGRATION_TEMPLATE_COVERAGE) {
      if (entry.status !== 'deterministic-ast') continue;
      for (const changeId of entry.templateIds) {
        const rule = rules.rules[changeId];
        const changePath = path.join(changesRoot, entry.providerId, `${changeId}.json`);
        if (!rule || !existsSync(changePath)) continue;
        try {
          const change = RegistryChangeSchema.parse(JSON.parse(readFileSync(changePath, 'utf8')));
          if (change.id !== changeId || change.provider !== entry.providerId || change.review.status !== 'reviewed' || change.review.reviewerKind !== 'human') continue;
          if (rule.changeDigest !== digest(change)) continue;
          const recipe = buildMigrationRecipe({ providerId: entry.providerId, changeId, changeDigest: rule.changeDigest, transformation: rule.transformation, supportedLanguages: entry.supportedLanguages, adapters: entry.supportedLanguages.map((language) => ({ language, adapterId: 'ecma-deterministic-ast-v1' as const })), sources: rule.sources, limitations: rule.limitations });
          recipes[recipe.recipeId] = recipe;
        } catch {
          // Registry assets are untrusted input to this loader; fail closed.
        }
      }
    }
    return MigrationRecipeLibrarySchema.parse({ schemaVersion: '1.0', recipes });
  } catch {
    return { schemaVersion: '1.0', recipes: {} };
  }
}

export function getVerifiedMigrationRecipe(repositoryRoot: string, providerId: string, changeId: string, changeDigest: string): MigrationRecipe | undefined {
  return resolveMigrationRecipe(loadVerifiedMigrationRecipeLibrary(repositoryRoot), providerId, changeId, changeDigest);
}

/** Resolve the locally verified recipe; the caller must bind its digest to the issued patch context. */
export function getVerifiedMigrationRecipeForChange(repositoryRoot: string, providerId: string, changeId: string): MigrationRecipe | undefined {
  const library = loadVerifiedMigrationRecipeLibrary(repositoryRoot);
  return library.recipes[`migration/${providerId}/${changeId}/v1`];
}

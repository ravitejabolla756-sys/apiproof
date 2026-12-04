# MY OWL V1 — Competitive Phase 2 Progress

## Checkpoint

- Branch: `codex/v1-competitive-phase-2`
- Base: `437939f0eec92a5657ce5283f71b1d07316144b5`
- Publication: none
- Deployment/database/GitHub writes: none
- Production project: unchanged

## Implemented locally

### Versioned recipe library

- Added `MigrationRecipeSchema` and `MigrationRecipeLibrarySchema` to the shared contracts.
- Recipes carry `schemaVersion`, stable `recipeId`, provider/change identity, exact registry digest, transformation, supported language adapters, explicit preconditions, official sources, limitations, and mandatory human review.
- Added a fail-closed server loader that emits recipes only when the catalog entry, human review metadata, registry change, and bundled transformation digest agree.

### Patch adapter

- Added `MigrationPatchAdapter` and `createMigrationPatchAdapter` to the core patching boundary.
- Existing migration verification now selects the deterministic adapter explicitly.
- AI-assisted generation remains opt-in and structured-target-only; missing model configuration returns a failed candidate rather than falling back or claiming a patch.

### Existing capabilities reused

- TypeScript AST target resolution and deterministic replacements.
- Exact source and plan provenance checks.
- Patch validation, redaction, allowed-path policy, disposable workspace, cleanup, and bounded verification sandbox.
- Red/green compatibility proof contract.
- Guarded, review-only Draft PR service and migration dashboard.

## Evidence

- Focused suite: **3 files, 111 tests passed** (`migration-recipe-library`, `verification-v2`, `patching`).
- Full TypeScript check: **PASS** (`pnpm typecheck`, exit 0).
- ESLint: **PASS** (`pnpm lint`, zero warnings, exit 0).
- Dependencies were installed offline from the existing lockfile/store in this isolated worktree.

### Snapshot completeness and red/green integration

- Added snapshot provenance for exact commit and recipe identity; discovered, required, retrieved, analyzed, skipped, and inaccessible paths; parser failures; truncation; dependency versions; limitations; and unresolved limitations.
- Added `COMPLETE`, `INCOMPLETE`, and `FAILED` completeness states with schema checks that enforce discovered → retrieved → analyzed membership for required files.
- The live verifier now loads a digest-bound reviewed recipe, analyzes the exact baseline and patched maps, derives before/after compatibility proofs from the reviewed registry, detects new affected changes, and requires red/green proof plus successful build/typecheck/test gates before it can persist `verified`.
- GitHub tree retrieval now carries the API `truncated` bit. Missing tree metadata fails closed. Existing file-count/byte bounds remain in force.
- Because the current TS/JS analyzer documents unresolved dynamic/module/whole-program analysis limits, the integrated pipeline marks those snapshots `INCOMPLETE`; no successful migration is claimed.
- Added regression cases for complete success-contract evidence, missing relevant files, affected files outside the retrieved scope, parser failures, truncated/resource-limited snapshots, SHA mismatch, remaining incompatibility, newly introduced incompatibility, and safely excluded documentation.
- Focused validation after the recipe and proof-bundle binding refinements: **8 files, 56 tests passed** (`verification-v2`, `migration-verification-boundary`, `migration-proof`, `migration-recipe-library`, `provider-rule-scope`, `github-live`, `migration-lifecycle`, and `migration-list-contract`). Workspace TypeScript: **PASS**. Targeted ESLint: **PASS**. `git diff --check`: **PASS**.
- Full sequential regression run after the final changes: all test files reached completion, but Vitest remained alive after printing file-level results and had to be interrupted; it emitted no aggregate totals. The captured output showed **36 failed tests across 9 suites**: `proposal-recovery` (10), `slack-outcomes` (15), `phase3-github-onboarding` (1), `phase1-production-integrity` (1), `proposal-baseline` (5), `web-backend` (1), `phase9a-first-run-ux` (1), `verification-workspace` (1), and `full-provider-pipeline.integration` (1). Proposal-related failures primarily use fixtures without verified recipes; the new fail-closed recipe boundary rejects them before remote writes. The remaining failures need fixture updates or independent diagnosis; no production guard was weakened. The ephemeral test credential prerequisite worked, and neither `MISSING_LOCAL_SEED_PASSWORD` nor SQLite `EBUSY` appeared. Since the runner did not emit a summary, aggregate pass/skip/todo counts are **not claimed**. A later focused regression correction updated the erification-workspace contract fixture to expect rejection of fake-sandbox evidence without snapshot/red-green binding; the affected test now passes. The full suite was not rerun after that test-only correction, so the full-suite failure count above is the earlier observed run.


### Migration dashboard completeness integration

- Added an explicit `Verification Incomplete` lifecycle state for records whose persisted report or snapshot says analysis is incomplete; malformed reports remain `Verification Unavailable`.
- The migrations API now returns only bounded completeness and limitation codes from schema-valid snapshot evidence. The client contract accepts the new state and preserves backward-compatible unavailable records.
- The review workbench displays a warning and the first four bounded analysis limitation codes and does not label the patch execution-verified.
- Regression coverage: **8 files, 56 tests passed** across the snapshot/proof and dashboard lifecycle/DTO contracts. Workspace TypeScript and targeted ESLint passed.

### Trusted PostgreSQL worker context — unresolved integration boundary

- Specialist review confirmed the current zero-argument bridge proves worker database identity only. The tenant-security candidate SQL and RLS policy remain session-membership-bound, and the PostgreSQL integration fixture does not exercise worker tenant reads/writes or lease-scoped access.
- A generic worker-set GUC or membership-only bridge would let a trusted worker role choose an arbitrary tenant. The safe design is narrow database-owned worker operations that derive workspace/requester/repository from a locked active job, check its lease and state transition, and grant only the required `EXECUTE` privileges.
- Candidate security SQL is explicitly unregistered and migration history `024–027` is unresolved. No worker-context code or SQL was added; registering or applying this contract would be unsafe before approved disposable-database evidence and migration-ID reconciliation.

The full regression suite executed after the test-only seed prerequisite was resolved with an ephemeral process-local random value. Its failures expose stale proposal fixtures that do not supply verified recipes; production remains fail-closed. No remote actions were performed.

## Not claimed

- No Docker sandbox execution was performed.
- No PostgreSQL or migration execution was performed.
- No live GitHub scan, branch, commit, Draft PR, or webhook was performed.
- No external AI model was called.
- Local FakeSandbox and fake transports remain test evidence only.

### Snapshot completeness contract follow-up — 2026-12-04

- Closed a contradictory-evidence gap: a snapshot cannot claim `COMPLETE` while any recipe-required file is also listed as skipped. The evaluator maps the invalid contract to `VERIFICATION_INCOMPLETE`.
- Regression validation: 5 files, **53 tests passed** (`verification-v2`, `migration-verification-boundary`, `migration-proof`, `provider-rule-scope`, `verification-workspace`). `@apiproof/shared` typecheck, targeted ESLint, and `git diff --check` passed.
- Change is local to the competitive Phase 2 branch; no publication or external actions.

### Reviewed recipe identity binding — 2026-12-04

- The red/green evaluator now compares snapshot `recipeId` with the independently resolved digest-bound recipe identity supplied by the live verifier. A mismatch returns `VERIFICATION_INCOMPLETE` with `SNAPSHOT_RECIPE_MISMATCH`.
- Focused validation: 5 files, **54/54 tests passed**. Shared and web TypeScript checks passed; targeted ESLint and `git diff --check` passed.
- Local commit: `0c0a206fd40724d2851463565c29d04279e13e49` (`fix: bind migration verification to reviewed recipe`). Worktree clean after commit.
- Worker tenant-context design remains fail-closed. The repository still has unresolved migration-history identifiers 024–027 and no independently approved disposable PostgreSQL evidence; no worker SQL or migration was registered.

### SQLite staging-test cleanup — 2026-12-04

- Staging database bootstrap tests previously closed the raw SQLite handle while leaving the process-wide adapter singleton pointing at it, then swallowed database/WAL/SHM removal errors.
- Teardown now closes through `closeDatabase()`, retries transient filesystem lock errors using bounded `fs.rm` retries, and fails if any database file remains.
- Validation: `staging-database-bootstrap.test.ts` **6/6 passed**; root test TypeScript check, targeted ESLint, and `git diff --check` passed.
- Local commit: `4f5f9b4f3df11da1d21d2b2cbc6c5140234d2010`.

### Proposal regression recovery recheck — 2026-12-04

- Reproduced the three previously identified suites: `proposal-recovery`, `slack-outcomes`, and `proposal-baseline`.
- Result: **30 failed, 23 passed across 3 files**. The failures share the same guard: `MIGRATION_RECIPE_UNVERIFIED` for synthetic Stripe fixture changes without a digest-bound human-reviewed deterministic recipe. Consequently the tests stop before their expected proposal lifecycle/transport assertions.
- This is not repaired by synthesizing a reviewed recipe or bypassing verification: doing so would turn unreviewed test data into authorization for a Draft PR path. These tests need a genuine registered reviewed recipe and a snapshot that the production analyzer can prove complete, or need to be redesigned to assert the new fail-closed outcome while retaining separate behavior coverage.
- No test production guard was weakened. Worker tenant integration remains blocked on authoritative migration history for IDs 024–027 and disposable PostgreSQL evidence; no database SQL was registered or executed.

### Full regression recovery — 2026-12-04

- Corrected recipe identity validation to retain underscore-bearing catalog change IDs while preserving exact provider/change/digest binding.
- Reordered proposal preflight so read-only repository identity and default-branch checks happen before expensive verification; invalid repository state remains specifically classified and no write path is reached.
- Reworked stale synthetic proposal tests to assert the fail-closed missing-recipe/incomplete-snapshot outcome with zero PR writes. Slack outcome tests now seed a test-only, digest-bound persisted proof contract; they do not invoke proposal creation or claim that a Docker migration executed.
- Focused regression: **10 files, 115/115 passed**. Full suite: **213 files passed, 3 skipped**; **1,653 passed, 16 skipped, 19 todo**; no failed tests. `pnpm typecheck`, targeted ESLint, and `git diff --check` passed.
- The positive full-provider proposal path now correctly ends `VERIFICATION_INCOMPLETE` when recipe-scoped static analysis cannot establish complete scope. This is expected fail-closed behavior and remains a product capability blocker, not a test bypass.
- No PostgreSQL worker-context integration was claimed or executed. Migration IDs 024–027 remain unreconciled and no approved disposable PostgreSQL evidence/runtime is available; existing production guard remains intact.

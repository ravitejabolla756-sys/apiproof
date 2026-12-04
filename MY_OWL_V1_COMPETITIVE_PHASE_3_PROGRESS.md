# MY OWL V1 — Competitive Phase 3 Progress

## Checkpoint

- Branch: `codex/v1-competitive-phase-3`
- Base Phase 2 checkpoint: `d26e5ce54f500c792eaacc14f5c3b142630783fe`
- Publication, deployment, production database, live GitHub writes: none
- Application dependencies: installed offline from the existing frozen lockfile; no manifest or lockfile changes

## COMP-17 — OpenAPI contract comparison

- Added `compareOpenApiContractsAtRevisions()` to `@apiproof/analyzers` for exact repository/spec-path SHA pairs.
- Parses bounded OpenAPI 3.0/3.1 JSON or YAML; rejects duplicate YAML keys and alias expansion; input is capped at 2 MiB.
- Resolves local `$ref` only. External, cyclic, unresolved, over-budget, path-item-reference, complex schema-composition, callback/link, and spec-version cases report `INCOMPLETE`.
- Compares operations, inherited/operation parameters, request bodies and media, response codes/media, required and optional schema properties, enums, and documented type/constraint changes. Unsupported or semantically malformed shapes return `INCOMPLETE`; changes with uncertain compatibility are explicitly `UNKNOWN`.
- The public analyzer entry point retrieves both documents through the repository provider using the requested full commit SHAs. GitHub reads return the resolved path, blob SHA and bytes; the adapter rejects path mismatches and the comparator verifies blob hashes against content. The raw comparator stays internal to the analyzer package API.
- Operation work is capped at 500; document and comparison traversal at 20,000 nodes; recursion at 128; bytes at 2 MiB. Reaching a bound cannot produce `COMPLETE`.
- Regression tests: **13 passed** (`tests/openapi-contract-comparison.test.ts`), plus **12 passed** in `tests/github-live.test.ts`, including an exact-ref metadata lookup assertion. Analyzer and core TypeScript: **PASS**. Targeted ESLint: **PASS**. `git diff --check`: **PASS**.
- Independent review findings were addressed: parameter serialization changes are surfaced as `UNKNOWN`; the public entry point uses provider reads pinned to each exact commit and validates returned path/blob evidence; and recursion/node-bound behavior has direct tests. Follow-up reviewer confirmed the provenance path and found no remaining critical issue.

## COMP-18 — Static TypeScript reachability

- Integrated bounded function-level reachability into every extracted TypeScript usage finding using `REACHABLE`, `UNREACHABLE`, or `UNKNOWN` with a reason code.
- Builds a local call/reference graph with a 20,000-node cap. ESM exported functions, direct exported object callables, and public/protected methods of exported classes are roots. Direct local references, inline callbacks passed to calls, and explicit constructor calls create graph edges.
- Private TypeScript members, ECMAScript `#private` members, and unused nested helpers are not exported roots. Module-level execution is not assumed because application entrypoint selection is not yet part of this analyzer.
- Dynamic dispatch/reflection, CommonJS export assignment, incomplete snapshots, and reached graph limits prevent `UNREACHABLE` claims. This remains bounded static evidence, not runtime or whole-program proof.
- Regression tests: **4 passed** (`tests/typescript-reachability.test.ts`), including exported roots, local helper paths, nested unused functions, callbacks, private constructors, `#private`, dynamic dispatch, partial snapshots, and unknown module entrypoints. Combined COMP-17/18 focused suite: **29 passed**. Analyzer/shared TypeScript: **PASS**. Targeted ESLint: **PASS**. `git diff --check`: **PASS**.
- Independent reviewer confirmed the nested-export, callback, and private-constructor fixes; no high-severity issue surfaced.

## COMP-19 — API impact graph

- `ApiProof.impact()` now emits a versioned `1.3` impact graph linking repository input, declared dependencies, static usages, matched findings, and the affected API change.
- Graph node IDs bind kind and identity; graph input digest binds source scan digest and canonical change digest. Output includes deterministic bounded nodes/edges, source locations, and reachability status without source snippets.
- Graph completeness becomes false for incomplete source coverage, insufficient matching evidence, or any graph limit. Oversized input arrays are rejected before sorting/copying; node and edge limits also stop expansion.
- Endpoint semantics are explicit: `PRODUCES_FINDING` (change to impact), `AFFECTS_USAGE` (change to usage), and `MATCHES_CHANGE` (impact to usage).
- Focused tests: **34 passed** across `tests/impact-graph.test.ts`, `tests/impact.test.ts`, and `tests/cli.test.ts`; they cover deterministic graph construction, endpoint kinds, partial evidence, invalid impact references, node/edge/impact limits, and CLI schema compatibility. Core/shared typecheck and targeted ESLint: **PASS**. Independent review confirmed all findings addressed.

## Remaining phase work

- COMP-17 OpenAPI comparison: locally committed and reviewer-verified.
- COMP-18 reachability analysis: locally committed and reviewer-verified.
- COMP-19 API impact graph: committed as `3985b5df`; focused validation and independent review passed.
- COMP-20 incremental scanning: implemented and committed as `1b12b195`; focused validation and workspace TypeScript passed.
- COMP-21 custom provider monitoring: committed as `6ce9cfb2`; focused validation and independent security review passed.
- COMP-22 monorepo intelligence: implemented and validated; see checkpoint below.
- COMP-23 analysis performance: implemented and validated; see checkpoint below.
- COMP-24 advanced intelligence integration: integrated completeness-aware multi-language source collection, productization and persisted workspace graphs. Focused regressions pass; final commit pending. Migration verification still fails closed when general TypeScript analysis caveats prevent proving recipe scope.

## Carried Phase 2 blockers

- Trusted PostgreSQL worker tenant operations require narrow DB-owned job/lease-bound operations and authoritative migration history for unresolved IDs 024–027. The security review recommends against a generic worker-selected tenant context. No worker authorization bypass, database mutation, migration registration, or production access occurred.
- The most recent full Phase 2 regression run did not emit aggregate counts because Vitest remained alive after test files completed. File-level results and the later focused fixture correction are in the Phase 2 progress report.
- Production remains **NO-GO**.

## COMP-24 — Advanced intelligence integration checkpoint — 2026-12-04

- Remote GitHub collection now reads source and dependency manifest files for the supported JavaScript/TypeScript, Python, Go, JVM, and C# analyzers. It records tree truncation and marks snapshots incomplete when the provider cannot supply authoritative truncation metadata; existing file and byte bounds remain enforced.
- Full scans and queued rescans propagate exact repository/workspace identity and snapshot completeness into productization. A scan is complete only when the captured source scope is explicitly complete, language support is known, and analyzer coverage is complete. Monorepo discovery is persisted through a bounded, sanitized projection; output truncation is explicitly recorded.
- Fixed in-memory TypeScript snapshots to retain sanitized manifests and lockfiles for dependency resolution. Added regression coverage proving exact npm lockfile versions are available from bounded in-memory analysis.
- Dynamic recipe IDs now accept the stable underscore form already emitted by the reviewed provider changelog parser, while disallowing path separators and traversal. Added recipe identity regression coverage.
- The full provider pipeline now confirms the current migration verifier returns `VERIFICATION_INCOMPLETE` and makes zero GitHub write calls when source-level static-analysis limitations prevent proving recipe scope. No completeness guard was weakened.
- Validation: **63/63 passed** across eight focused files (dependency resolution, migration recipes, full provider pipeline, scan reliability, productization proof, workspace discovery, worker contract, and provider change monitor). Workspace `pnpm typecheck`, targeted ESLint, and `git diff --check` passed.
- Remaining boundary: TypeScript analyzer caveats currently become unresolved recipe-scope limitations even for a complete exact-SHA fixture. The required scope-specific proof model is not implemented, so such migrations cannot proceed to a VERIFIED result. This is a documented fail-closed limitation, not a passed migration verification.

## COMP-20 — Incremental scanning and index provenance

- Changed/new source files are always reanalyzed, including files with no baseline usage node; source changes invalidate reuse of all known compatibility change results.
- New-file detection follows current analyzer support, including Python `.pyi` and TypeScript/JavaScript, Python, Go, Java, Kotlin, and C#. Unsupported Ruby/Rust extensions are not treated as supported analyzer inputs.
- Reusable indexes carry repository ID, baseline SHA, and graph digest; both incremental planning and complexity reporting reject stale or mismatched indexes.
- Compatibility results are sorted canonically to keep graph output deterministic.
- Validation: `tests/incremental-graph-v2.test.ts` **10/10 passed**; workspace `pnpm typecheck`, targeted ESLint, and `git diff --check` passed. Independent reviewer found no remaining issue.
- Local commit `1b12b195`; no publication.

## COMP-21 — Registered custom provider-source monitoring

- Added an operator-registered generic official-source path keyed by stable source ID, reusing the existing bounded fetcher and conservative generic parser.
- Registration requires a separate owner source-admin token and an exact deployment-configured host allowlist (`APIPROOF_PROVIDER_SOURCE_ADMIN_TOKEN`, `APIPROOF_CUSTOM_PROVIDER_SOURCE_HOSTS`). The ordinary worker signature cannot register sources.
- Multiple custom sources may share one provider ID without sharing snapshot/health identity. The existing database source table is reused; no migration was added.
- Changed-source candidates remain globally scoped `needs_review`; custom sources do not enqueue Slack notifications or repository/provider rescans. Scanner coverage and reviewed production rules remain separate.
- Added scheduler and source-health support, a custom-source route, and deterministic tests for allowlist admission, owner/worker authorization separation, same-provider source identity, schedule state, health, and no side effects.
- Validation: **43 tests passed** across five focused files; workspace `pnpm typecheck`, targeted ESLint, and `git diff --check` passed. Coverage includes source registration/authorization/health/scheduling, no customer side effects, DNS rebinding defenses, reserved and private address rejection, owner-rate-limit behavior despite forwarded IP changes, and pinning the connector lookup callback. Changed source and test modules are all under 500 lines.
- Transport hardening: production HTTPS fetch pins the connection lookup to a validated public address while retaining the URL hostname for TLS certificate/SNI checks; every DNS answer is checked against blocked/special-use ranges, same-host redirects are re-resolved and revalidated, response headers cap at 16 KiB, body bytes cap at 5 MB, and request timeouts remain enforced. Admin request bodies cap at 8 KiB; source-admin attempts use fail-closed shared DB rate limits and successful registrations emit a safe ID-only audit event. Tests use injected local transports only; no custom source has been configured or fetched.
- Operations gate: the valid owner credential has a shared fail-closed quota. Deployments must provision it as a high-entropy secret and apply ingress-level throttling for invalid credentials; untrusted forwarded addresses are not used to create rate-limit database keys.

## COMP-22 — Bounded mixed-language monorepo package discovery

- Added `discoverRepositoryWorkspace()` to `@apiproof/analyzers`; it converts already captured files into a validated `RepositoryWorkspace` without running package managers, resolving the network, or executing repository scripts.
- Discovers npm `package.json`, Go `go.mod`, Python `pyproject.toml`, and requirements manifests. It preserves declared dependency sections/ranges and derives deterministic workspace edges for npm `workspace:` declarations and Go module/replacement relationships, including version-specific replacements.
- Adds optional `workspacePackageId` references to the shared dependency contract and validates that each target belongs to the same repository workspace.
- Completeness fails closed when the caller cannot prove the captured scope, a supported manifest/parser shape is malformed or unsupported, dependency evidence is omitted/ambiguous, or input/output limits are reached. Unsupported known formats (including Maven/Gradle, Cargo, Pipfile/setup.py/setup.cfg) remain explicit `INCOMPLETE` diagnostics.
- Bounds sanitized input to 10,000 inspected entries and 500 diagnostics, package output to 20,000 packages, and total dependency evidence to 50,000. Source-language classification and local package lookups use indexed path/name maps rather than repeated whole-repository scans.
- Focused tests: **14 passed** across three files, covering mixed TypeScript/Go/Python packages, local dependency edges, Go replacement precedence, malformed/unterminated/unsupported manifests, incomplete snapshots, unrelated files, schema cross-references, and resource bounds. Workspace `pnpm typecheck`, targeted ESLint, `git diff --check`, and independent COMP-22 review passed.

## COMP-23 — Avoid duplicate graph validation on incremental planning

- Incremental planning and complexity reporting parse the usage graph once. If an index is absent, they construct it directly from that validated graph instead of reparsing and hashing the same graph again.
- Caller-supplied indexes continue to be checked against repository ID, baseline SHA, and a digest of the supplied graph. The stale/cross-repository protection is unchanged.
- Focused tests: **11 passed** (`tests/incremental-graph-v2.test.ts`), including output equivalence between generated and supplied indexes, mismatched-index rejection, and deterministic input ordering. Shared-package typecheck, targeted ESLint, `git diff --check`, and independent COMP-23 review passed.


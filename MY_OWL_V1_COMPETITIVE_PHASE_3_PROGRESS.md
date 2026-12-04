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

## Remaining phase work

- COMP-18 reachability analysis: locally implemented and verified; commit pending.
- COMP-19 API impact graph: not started.
- COMP-20 incremental scanning: not started.
- COMP-21 custom provider monitoring: not started.
- COMP-22 monorepo intelligence: not started.
- COMP-23 analysis performance: not started.
- COMP-24 advanced intelligence integration: not started.

## Carried Phase 2 blockers

- Trusted PostgreSQL worker tenant operations require narrow DB-owned job/lease-bound operations and authoritative migration history for unresolved IDs 024–027. The security review recommends against a generic worker-selected tenant context. No worker authorization bypass, database mutation, migration registration, or production access occurred.
- The most recent full Phase 2 regression run did not emit aggregate counts because Vitest remained alive after test files completed. File-level results and the later focused fixture correction are in the Phase 2 progress report.
- Production remains **NO-GO**.

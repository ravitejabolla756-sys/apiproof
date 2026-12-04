# MY OWL Competitive Phase 4 Progress

## Workspace checkpoint

- Branch: `codex/v1-competitive-phase-4`
- Phase 2 closure and Phase 3 history were integrated locally at `dd3578509b2f3f798f4ce23b4258e2d37859ea89` after reviewing the divergent ancestry.
- The release-candidate worktree remains separate and untouched.
- Trusted PostgreSQL worker-context acceptance, migration reconciliation, and staging/live-provider checks remain externally gated; this work does not alter those gates.
- Local worker-auth plus Phase 2 SQLite upgrade/multi-tenant regression checks passed **25/25**. The PostgreSQL worker-role integration suite was intentionally skipped with its admin URL unset; no database was contacted.
- The prior Phase 2 report predates the competitive closure work and is not used as current closure evidence.

## 2026-12-05 verification and regression checkpoint

- Snapshot-scope follow-up commit: `117f70f5214eaabe148474bf3b5c2fcc8350604e`.
- OpenAPI resource-budget follow-up: node-limit traversal now stops once the bounded node budget is exhausted; depth and node-budget regressions are separate. Focused OpenAPI suite passed **14/14**.
- Final full Vitest: **227 files passed, 3 skipped; 1,739 passed, 16 skipped, 19 todo, zero failures**. The run used four workers and scoped local permissions for loopback and a temporary Windows junction. PostgreSQL integration remained skipped with all database connection variables unset.
- Phase 2 worker/SQLite focused regression: **47 passed, 2 skipped**. The two skips are the external PostgreSQL worker-role cases; no database was contacted. The process-local ephemeral seed credential remains non-persistent, and no SQLite `EBUSY` cleanup issue reproduced.
- Root `pnpm typecheck` and `pnpm lint` passed. Root `pnpm build` passed using `.next-phase4-resume`: Next.js 15.5.29 generated **88/88** static pages; workspace and VS Code extension builds passed. Build-generated edits to `apps/web/next-env.d.ts` and `apps/web/tsconfig.json` were restored.
- PostgreSQL fixture safety follow-up: destructive integration suites now require an explicit opt-in and accept only loopback connections to the dedicated `apiproof_security` database; role identifiers and SQL password literals are validated/escaped. Guard tests passed **4/4**. Actual PostgreSQL integration remained skipped because the local Docker engine is unavailable.
- Fixture safety and handoff correction committed locally as `1361759f`.
- Trusted worker tenant-context remains incomplete: current code checks the worker database role, but RLS-safe per-job tenant context and execution against the resolved migration/schema baseline still require approved database evidence. No database was contacted or changed.

## Implemented locally

### Verification snapshot completeness hardening

- Complete evidence now accounts for every discovered repository path as either recipe-required or explicitly excluded with a constrained reason.
- Red/green evidence binds pre-patch and post-patch usage locations and patch targets to retrieved, analyzed recipe scope.
- Validation: verification snapshot, migration boundary, provider-rule and workspace suites passed **49/49**; repository TypeScript check and changed-file ESLint passed.
- Local commit: `f68762fcd6f284157490c30b67ab76c5a37be4f1`.
- Follow-up hardening: extracted bounded recipe-scope derivation so `.git` and `node_modules` metadata are excluded before package-manifest discovery; `FAILED` snapshots require a recorded unresolved failure; red/green verification rejects both `FAILED` analysis and insufficient dependency evidence. Focused migration/proof regression passed **47/47**, web TypeScript check passed, and changed-file ESLint passed. These are local checks; PostgreSQL execution and external sandbox acceptance remain gated.

### COMP-25 — CLI shared-engine scan

- Added `apiproof compat-scan <clean-git-repository> [--json]`, backed by `runProductizationScan` and the reviewed compatibility registry.
- The snapshot reader binds analysis to the exact clean Git HEAD, rejects subdirectory roots, does not follow symlinks or execute repository code, and enforces file, byte, entry and depth limits.
- Unclassified, unreadable, hidden, unsupported or over-budget paths are reported as limitations and force incomplete analysis. `.git` and `node_modules` are omitted by explicit policy.
- Local scan performs no network calls and reports the shared engine's no-external-AI privacy contract.
- Validation: bounded snapshot and end-to-end CLI suites passed **4/4**; CLI package typecheck and changed-file ESLint passed.
- COMP-25 is implemented and committed locally as `ea63340881c84c8c9182a8dc37eac81d7a77fd2c`.

### Regression recovery and worker-context review

- A full-suite failure exposed an empty-IR identity guard defect: a provider discovered from a manifest but with no detected usages was incorrectly treated as foreign-provider IR. The guard now rejects mixed or nonmatching nonempty IR while allowing an empty usage set to be evaluated using the existing completeness/version gates.
- The shared synthetic Stripe fixture declared SDK `^16`/16.12 while tests exercised the reviewed `>=17 <18` coupon-removal rule. The fixture now uses `^17`/17.0.0; rule scope was not broadened.
- Validation: normalized compatibility **4/4**, provider worker **9/9**, legacy scan suite **17/17**, migration/onboarding/first-run/Slack/backend suites **73/73**, OpenAPI resource-budget case **1/1**.
- Complete regression: **221 files passed, 3 skipped; 1,713 tests passed, 16 skipped, 19 todo, zero failed**. PostgreSQL role integration was skipped with `TEST_POSTGRES_ADMIN_URL` empty; no database was contacted.
- Full `pnpm typecheck`, `pnpm lint`, and `pnpm build` passed at the earlier checkpoint. See the dated checkpoint above for updated results.
- Trusted PostgreSQL worker authorization remains externally unverified. Its local HMAC and SQLite tests passed **25/25**; the PostgreSQL-only integration remains gated on an approved disposable database.
- Compatibility empty-IR handling and fixture alignment are included in the integrated Phase 4 history and covered by the full regression checkpoint above.

### COMP-26 — Read-only local MCP server

- Added the official `@modelcontextprotocol/server` 2.4.0 stdio SDK to the CLI package and exposed `pnpm apiproof:mcp` / `apiproof-mcp`.
- The server advertises one tool only: `compat_scan`. It shares the CLI's exact clean-Git-HEAD snapshot and `runProductizationScan` path, with explicit read-only, idempotent, closed-world annotations.
- The tool executes no repository code, performs no network/GitHub/database/migration operations, returns no source contents, and caps paths, usages, limitations and compatibility results in a 512 KiB response budget. Dirty repositories fail with a safe structured error.
- Focused validation: CLI package typecheck and build passed; MCP protocol and CLI snapshot tests passed **5/5**. The protocol test performs initialize, tool listing and real stdio tool calls, verifies only one read-only tool is listed, checks the returned SHA against `git rev-parse HEAD`, verifies the 512 KiB cap, and confirms dirty-source errors do not expose source.
- Phase 4 closure validation is recorded below, including a successful isolated production build.

## Phase 4 tasks completed locally

- COMP-25 through COMP-32 have local implementations. The handoff records the current committed evidence; the branch remains local and unpublished.

### COMP-30 — Repository compatibility policies

- Added strict version 1 policy contract at `.apiproof/compatibility-policy.json`, with required providers and blocking severity thresholds.
- The shared scan engine evaluates policy without filtering results. Incomplete analysis, missing required providers, configured affected findings, unclassified affected findings, and `NEEDS_REVIEW` results fail the policy.
- Local CLI scans bind the policy file to the clean Git commit, enforce a 16 KiB limit, and mark invalid, uncommitted or otherwise unclassified hidden configuration incomplete. The GitHub reader fetches only the exact policy path; other hidden paths remain excluded.
- Added policy format and behavior documentation. No database migration, external call, repository write, or tenant-policy change was introduced.
- Validation: policy contract, local snapshot/CLI and remote retrieval suites passed **18/18**; shared, analyzer, CLI and web TypeScript checks passed.
- CLI, MCP, VS Code, synchronous web scan and async worker consume the same shared policy-aware productization result. Findings remain visible; policy failures are separate from scan completeness.

### COMP-31 — JSON, Markdown, SARIF and CSV exports

- Added `apiproof compat-export <clean-repository> --format <json|markdown|sarif|csv>`; all formats serialize one commit-bound shared-engine result and include completeness/policy evidence where supported.
- JSON preserves structured results; Markdown escapes untrusted content; SARIF 2.1.0 emits affected/review-required findings and source locations; CSV covers every compatibility result and escapes spreadsheet formula prefixes.
- Every output has a 10 MiB limit, omits repository source and snippets, and preserves a nonzero exit for incomplete analysis or a failed policy.
- Documentation: `docs/compatibility-exports.md`. Formatter and CLI integration tests pass, including SARIF 2.1.0 output and source-free structured/Markdown output.

### COMP-32 — Shared engine integration

- The shared policy/completeness result is returned by CLI and MCP, surfaced in the VS Code output channel, returned by synchronous scan calls and persisted in the bounded async worker projection.
- Focused CLI/MCP/VS Code integration tests pass. Full regression: **226 files passed, 3 skipped; 1,735 passed, 16 skipped, 19 todo, zero failures**.
- Root `pnpm typecheck` and `pnpm lint` pass; the VS Code extension bundle passes.
- Root `$env:NEXT_DIST_DIR='.next-phase4'; pnpm build` passed after allowing the approved local build to fetch Google Fonts. Next.js 15.5.29 compiled, checked types, generated all **88** static pages and collected traces; the VS Code extension bundle also passed. The first sandboxed build could not resolve `fonts.googleapis.com`; the isolated elevated run completed successfully.
- Next.js rewrote `apps/web/next-env.d.ts` and `apps/web/tsconfig.json` to reference `.next-phase4`; both generated edits were restored to the committed versions after the successful build.

No push, deployment, production database access, migration, live GitHub write, external AI processing, marketplace publication, or billing activation has occurred.

### COMP-27 — Private and offline repository scanning

- The CLI and MCP both use the same bounded local snapshot reader and deterministic productization engine; source is read locally and is not returned, uploaded, or sent to external AI.
- The scanner requires a clean commit-bound Git repository, avoids executing package scripts or repository source, rejects symlink following, and reports unclassified paths/limits as incomplete.
- Validation: snapshot privacy suite passed **5/5**, including the committed-source fixture containing executable top-level file-writing code (marker was not created) and an assertion of zero `fetch` calls. The analysis completed against a clean local snapshot; the MCP protocol suite had passed **1/1** in the preceding focused run.

### COMP-28 — VS Code extension

- Added a local extension scaffold with a workspace scan command and Problems-panel diagnostics backed by a separate Node worker that calls the same `scanLocalCompatibility` engine path.
- The extension requires a trusted workspace, supports multi-root folder selection, uses an argument-array child-process call with no shell, maps evidence only to paths inside the selected repository, and reports incomplete snapshots as provisional.
- Validation: extension typecheck and esbuild passed; report-mapping tests passed **3/3**; the compiled worker scanned a disposable committed fixture and returned `COMPATIBILITY_SCAN_COMPLETED` bound to its exact SHA. Changed-file ESLint passed.
- The extension host/UI was not launched in this checkpoint. No VSIX packaging or marketplace publication was performed.

### COMP-29 — Versioned compatibility intelligence API

- Added authenticated `GET /api/v1/compatibility/intelligence` with shared strict `apiVersion: "v1"` schemas, deterministic SHA-256 `dataVersion`, official/reviewed registry projections, provider filtering and bounded 1–100 record cursor pagination.
- Cursors bind to the complete registry data version and active provider filter; malformed, repeated, unknown and stale query inputs fail with safe 400 responses. Responses are private/no-store and contain no tenant repository data.
- Validation: new API suite plus existing compatibility-proof API suite passed **5/5**; shared and web package typechecks passed.

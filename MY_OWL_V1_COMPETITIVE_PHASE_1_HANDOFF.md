# MY OWL V1 — Competitive Phase 1 Handoff

## Current state

Local branch `codex/v1-competitive-phase-1` contains the Phase 1 additive provider/calendar/coverage, exact-SHA advisory, risk/suppression persistence and calendar-date model work. It has not been pushed. The release candidate and production configuration were not touched.

Starting commit: `b7af00be1912ba6a5d38ba569e4e9cc2567a8e80`.

Verified local closure checkpoint: `8fb1d957`.

Closure evidence: latest single-worker Vitest **211 files passed, 3 skipped; 1,631 passed, 16 skipped, 19 TODO**; combined targeted Phase 1/persistence/exact-SHA/migration/static suites passed; `pnpm typecheck` and `pnpm lint` passed. No push, hosted CI, database connection, deployment, live GitHub read/write or provider activation occurred.

## Files added or changed

- `apps/web/src/lib/server/provider-change-monitor.ts` — persist dates; skip disabled sources.
- `apps/web/src/lib/server/provider-source-fetch.ts` — handle 304 before redirects.
- `apps/web/src/lib/server/provider-deprecation-calendar.ts` — evidence-backed calendar projection.
- `apps/web/src/lib/server/provider-coverage-priority.ts` — canonical priority matrix.
- `apps/web/src/lib/server/provider-risk-score.ts` — deterministic advisory risk score.
- `apps/web/src/lib/server/finding-suppression-policy.ts` — policy-only tenant/role/reason/expiry gate.
- `apps/web/src/lib/server/db/finding-risk-suppression-migration.ts` — unique forward-only migration `028` for risk, suppression and triage storage.
- `apps/web/src/lib/server/db/provider-calendar-migration.ts` — unique forward-only migration `029` for separate removal-date evidence.
- `apps/web/src/lib/server/finding-risk-suppression.ts` — session-backed tenant/capability persistence service with idempotency and reversible triage.
- `docs/postgres-tenant-security-migration.sql` — prepared command-specific policies for the new tables; not executed.
- `tests/finding-risk-suppression.test.ts` — local persistence, tenant and idempotency tests.
- `apps/web/src/lib/server/github-pr-compatibility.ts` — offline, disabled-by-default PR advisory.
- `tests/github-pr-compatibility-exact-sha.test.ts` — exact repository/base/head binding and stale-result rejection tests.
- `apps/web/src/app/api/internal/provider-intelligence/status/route.ts` — protected calendar output.
- `apps/web/src/app/api/provider-coverage/route.ts` — authenticated priority coverage output.
- `.env.example` — documents `APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY=false`.
- `tests/competitive-phase-1.test.ts` — 8 focused Phase 1 contract tests.

## Required next goal

1. Review and commit this local diff only on `codex/v1-competitive-phase-1`.
2. Run migration `028` only after owner-approved disposable PostgreSQL identity, migration-ledger compatibility, grants, policy read-back and rollback evidence are available.
3. Extend the exact-SHA contract with approved live changed-file/head acquisition; keep Checks API permissions, GitHub reads/writes and idempotency separately approved.
4. Add calendar provenance/pagination and a customer-facing read-only surface after the API contract is approved.
5. Run the full CI-equivalent suite, including PostgreSQL 17.2 jobs, only in an approved disposable/hosted environment.

## Release decision

Production remains **NO-GO**. Phase 1 local evidence does not authorize publication, staging deployment, production migration, paid billing, live GitHub writes or provider activation. PostgreSQL acceptance remains `BLOCKED_EXTERNAL`.

## Phase 2 entry boundary

Phase 2 may begin locally from this closure checkpoint for COMP-09–COMP-16. It must preserve the feature gates and write-free boundaries. Any live GitHub diff/head acquisition, Draft PR generation, database migration execution, AI processing of customer code, deployment, hosted CI publication or production operation requires separate approval and evidence.

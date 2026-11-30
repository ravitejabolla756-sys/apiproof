# MY OWL V1 — Competitive Phase 1 Handoff

## Current state

Local branch `codex/v1-competitive-phase-1` contains the Phase 1 additive provider/calendar/coverage and advisory policy work. It has not been pushed. The release candidate and production configuration were not touched.

Starting commit: `b7af00be1912ba6a5d38ba569e4e9cc2567a8e80`.

## Files added or changed

- `apps/web/src/lib/server/provider-change-monitor.ts` — persist dates; skip disabled sources.
- `apps/web/src/lib/server/provider-source-fetch.ts` — handle 304 before redirects.
- `apps/web/src/lib/server/provider-deprecation-calendar.ts` — evidence-backed calendar projection.
- `apps/web/src/lib/server/provider-coverage-priority.ts` — canonical priority matrix.
- `apps/web/src/lib/server/provider-risk-score.ts` — deterministic advisory risk score.
- `apps/web/src/lib/server/finding-suppression-policy.ts` — policy-only tenant/role/reason/expiry gate.
- `apps/web/src/lib/server/github-pr-compatibility.ts` — offline, disabled-by-default PR advisory.
- `apps/web/src/app/api/internal/provider-intelligence/status/route.ts` — protected calendar output.
- `apps/web/src/app/api/provider-coverage/route.ts` — authenticated priority coverage output.
- `.env.example` — documents `APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY=false`.
- `tests/competitive-phase-1.test.ts` — 8 focused Phase 1 contract tests.

## Required next goal

1. Review this local diff and commit it only on `codex/v1-competitive-phase-1`.
2. Add persistent risk assessments and reversible suppressions only after owner-approved migration identity and disposable PostgreSQL evidence.
3. Build an exact-SHA PR compatibility path with no GitHub writes until a separate authorization covers Checks API permissions and idempotency.
4. Add calendar provenance/pagination and a customer-facing read-only surface after the API contract is approved.
5. Run the full CI-equivalent suite, including PostgreSQL 17.2 jobs, only in an approved disposable/hosted environment.

## Release decision

Production remains **NO-GO**. Phase 1 local evidence does not authorize publication, staging deployment, production migration, paid billing, live GitHub writes or provider activation.

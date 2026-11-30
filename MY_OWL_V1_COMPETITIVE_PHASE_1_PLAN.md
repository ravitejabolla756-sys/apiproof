# MY OWL V1 — Competitive Development Phase 1 Plan

Date: 2026-12-01 (Asia/Calcutta)

## Scope and safety boundary

This phase is implemented only on the local branch `codex/v1-competitive-phase-1` in the isolated worktree `C:\Users\bolla\.codex\worktrees\v1-competitive-phase-1\YC-my-owl-v1`. The release-candidate worktree, Vercel projects, production databases, billing, live GitHub writes, provider credentials and production workers are out of scope.

The phase extends existing provider intelligence and compatibility systems. It does not create a parallel provider registry, bypass human review, promote unverified source evidence, or enable external automation.

## Baseline

- Base commit: `b7af00be1912ba6a5d38ba569e4e9cc2567a8e80`
- Published release candidate remains: `a1c2af8909909e68f3dc1e969679bfc2676cd446`
- Hosted CI evidence remains historical and unchanged: run `44994277820`, successful, including PostgreSQL tenant/worker integration `12/12`.
- Production decision remains **NO-GO**.

## Workstreams

| ID | Deliverable | Safety boundary | Acceptance evidence |
|---|---|---|---|
| COMP-01 | Continuous provider-change monitoring | Existing scheduler and monitor only; source updates remain review-only | Source refresh, deduplication, freshness and failure tests |
| COMP-02 | Deprecation and sunset calendar | Derived from persisted official evidence; no invented dates | Deterministic calendar projection and date tests |
| COMP-03 | Source freshness and reliability | No production activation; stale/failing sources are visible | Health/readiness contract and stale/failure tests |
| COMP-04 | GitHub PR compatibility checks | Advisory-only, disabled by default, no live PR writes/checks | Feature-gate contract and offline diff tests |
| COMP-05 | Risk scoring | Explainable deterministic score; never overrides review or authorization | Score/rule tests and audit fields |
| COMP-06 | Finding dismissal/suppression | Tenant-bound, reversible, auditable; no delete or cross-tenant effect | Authorization and suppression tests |
| COMP-07 | Priority provider coverage | Report coverage honestly for OpenAI, Anthropic, Stripe, GitHub, Supabase, Twilio, Gemini, Slack, Shopify and AWS | Matrix identifies monitored, reviewed, template and missing states |
| COMP-08 | Phase integration | Existing APIs and UI consume additive contracts only when enabled | Focused integration suite, typecheck, lint and release documentation |

## Execution order

1. Inventory existing provider, finding and GitHub contracts.
2. Implement the smallest additive provider evidence/calendar/freshness contracts and tests.
3. Implement advisory-only PR and explainable risk/suppression contracts without enabling live behavior.
4. Add priority coverage reporting and integrate status/reporting surfaces.
5. Run focused tests, typecheck, lint and build checks; review the diff for production and external side effects.
6. Commit locally on this branch only and document unresolved external gates.

## Non-goals

- No push, pull request, merge or deployment.
- No production migration or database connection.
- No live GitHub App installation, PR creation, repository write or provider API call.
- No paid billing, notifications, provider activation or scheduler-secret provisioning.
- No claim of production readiness from local tests or source-only evidence.

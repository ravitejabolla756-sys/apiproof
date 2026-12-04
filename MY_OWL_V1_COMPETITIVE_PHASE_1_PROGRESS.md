# MY OWL V1 — Competitive Phase 1 Progress

Date: 2026-12-01 (Asia/Calcutta)
Branch: `codex/v1-competitive-phase-1`
Worktree: `C:\Users\bolla\.codex\worktrees\v1-competitive-phase-1\YC-my-owl-v1`
Base: `b7af00be1912ba6a5d38ba569e4e9cc2567a8e80`

## Safety status

- The release-candidate worktree was not modified.
- No push, PR, merge, deployment, Vercel change, database connection, migration, billing activation, provider activation or live GitHub write was performed.
- `PROVIDER_INTELLIGENCE_V1_ENABLED` remains false by default.
- `APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY` is documented false by default and has no live GitHub caller.

## Current implementation

### COMP-01 — provider change monitoring: PARTIAL / IMPROVED

Reused the existing 19-source monitor, bounded official-source fetcher, parser adapters, review queue, rescan queues and scheduler contracts. Fixed four correctness defects: persisted publication/effective dates, disabled sources are skipped for direct and full refreshes, successful HTTP 304 responses are recognized before redirect handling and refresh `last_success_at`, and a partially failed refresh now returns HTTP 503 so the existing hosted curl job cannot report a false success.

### COMP-02 — deprecation/sunset calendar: LOCAL MODEL COMPLETE / HOSTED VERIFICATION PENDING

Added `provider-deprecation-calendar.ts` and included the calendar in the protected internal provider-intelligence status response. Migration `029` adds separate `removal_at` storage without rewriting migration `015`; new refreshes persist `effective_at` and `removal_at` independently. Dates are read only from persisted evidence or candidate payloads; missing dates remain `undated`.

### COMP-03 — source freshness/reliability: PARTIAL

Existing source-health reporting remains authoritative for `never-run`, `healthy`, `due`, `failing` and `disabled` states. The 304 fix prevents false staleness after successful conditional fetches. Hosted scheduler execution, alert delivery and source availability remain unverified.

### COMP-04 — GitHub PR compatibility: EXACT-SHA ADVISORY CONTRACT ONLY

Added an offline, feature-gated exact-SHA projection that requires a valid repository/base/head snapshot, scanned-base equality, optional expected-head equality and sanitized changed paths before intersecting changed paths with already-authorized findings. It cannot call GitHub, publish checks, create PRs, write repositories or authorize merges. Changed-file acquisition and live head verification remain external evidence requirements.

### COMP-05 — risk scoring: LOCAL PERSISTENCE COMPLETE / POSTGRES ACCEPTANCE BLOCKED

Added deterministic, explainable score/band calculation using reviewed severity, confidence, evidence coverage, static/dynamic evidence and overdue date. Migration `028` adds immutable risk-assessment rows with policy version, factors, source digest, scan linkage and workspace/idempotency keys. The tenant-bound service requires a live session context and `provider_rules:review`; replay with changed factors or source digest fails closed. Risk assessment storage does not change finding lifecycle status.

### COMP-06 — finding dismissal/suppression: LOCAL PERSISTENCE COMPLETE / POSTGRES ACCEPTANCE BLOCKED

Added tenant/role/reason/expiry policy validation plus migration `028` tables for reversible suppressions and append-only triage events. The service requires session-backed tenant context, owner/admin `provider_rules:review`, atomic active-suppression conflict handling and idempotent suppression/unsuppression events. No finding lifecycle status is silently changed. API/UI integration remains a later task.

### COMP-07 — priority provider coverage: PARTIAL / EXPOSED

Added an explicit matrix for canonical provider IDs: OpenAI, Anthropic, Stripe, GitHub, Supabase, Twilio, Google Gemini (`google-gemini`), Slack, Shopify and AWS. The authenticated provider-coverage response now distinguishes monitoring, discovery, reviewed rules and verified templates. It does not infer support from discovery.

### COMP-08 — phase integration: PARTIAL

Calendar and coverage projections are exposed only through existing protected read-only surfaces. No production rollout, external activation or live PR path was added.

## Verification

- Focused Phase 1/provider suite before persistence hardening: **5 files, 48 tests passed**.
- Persistence and RLS static suite after hardening: **2 files, 5 tests passed**.
- Phase 1 plus migration compatibility regression after migration `029`: **3 files, 29 tests passed**.
- Combined Phase 1 regression after both implementation slices: **6 files, 39 tests passed**.
- Latest full single-worker Vitest run after migration `029`: **211 files passed, 3 skipped; 1,631 passed, 16 skipped, 19 TODO**. The unconstrained parallel run is not valid evidence because shared SQLite fixtures raced (`MISSING_LOCAL_SEED_PASSWORD`/`EBUSY`); the sequential run passed.
- Repository-wide TypeScript: **PASS** (`pnpm typecheck`).
- Repository-wide ESLint: **PASS**, zero warnings (`pnpm lint`).
- Production build: **PASS**, Next.js compiled and generated 87 static pages.
- PostgreSQL tenant/RLS/grants/worker execution: **not run in this local worktree**; no database access was attempted. Candidate policy SQL is prepared but not applied.
- Hosted CI: **not run for this local branch**; no publication was authorized.

## Remaining blockers

1. Risk scoring and suppression need approved disposable PostgreSQL migration execution, session-backed RLS read-back, grants/role evidence, concurrency tests and rollback evidence. Local SQLite persistence is not production acceptance.
2. PR compatibility still needs live changed-file acquisition and authoritative head verification; Checks API writes, PR reads and repository access remain separately gated.
3. Calendar needs an explicit event/removal date model, provenance fields and pagination before broad customer exposure.
4. Existing migration IDs 024–027 remain unresolved historical collisions; they were not changed. New local migrations `028` and `029` are unique and forward-only, but require approved database compatibility evidence before execution.
5. Live scheduler, provider sources, staging PostgreSQL, backup/restore, monitoring and GitHub journey remain unverified.

Production remains **NO-GO**.

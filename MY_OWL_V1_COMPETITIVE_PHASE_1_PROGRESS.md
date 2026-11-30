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

### COMP-02 — deprecation/sunset calendar: PARTIAL

Added `provider-deprecation-calendar.ts` and included the calendar in the protected internal provider-intelligence status response. Dates are read only from persisted evidence or candidate payloads; missing dates remain `undated`. Separate `effective_at` and `removal_at` storage is not yet modeled.

### COMP-03 — source freshness/reliability: PARTIAL

Existing source-health reporting remains authoritative for `never-run`, `healthy`, `due`, `failing` and `disabled` states. The 304 fix prevents false staleness after successful conditional fetches. Hosted scheduler execution, alert delivery and source availability remain unverified.

### COMP-04 — GitHub PR compatibility: ADVISORY CONTRACT ONLY

Added an offline, feature-gated projection that intersects changed paths with already-authorized findings and computes advisory risk. It cannot call GitHub, publish checks, create PRs, write repositories or authorize merges. A real PR diff/head-SHA integration remains intentionally unimplemented.

### COMP-05 — risk scoring: POLICY ONLY

Added deterministic, explainable score/band calculation using reviewed severity, confidence, evidence coverage, static/dynamic evidence and overdue date. No score is persisted or used to change finding status.

### COMP-06 — finding dismissal/suppression: POLICY ONLY

Added a tenant/role/reason/expiry policy boundary. It performs no mutation. Persistent suppression, reversible events, RLS and API/UI integration remain blocked on approved migration identity and PostgreSQL evidence.

### COMP-07 — priority provider coverage: PARTIAL / EXPOSED

Added an explicit matrix for canonical provider IDs: OpenAI, Anthropic, Stripe, GitHub, Supabase, Twilio, Google Gemini (`google-gemini`), Slack, Shopify and AWS. The authenticated provider-coverage response now distinguishes monitoring, discovery, reviewed rules and verified templates. It does not infer support from discovery.

### COMP-08 — phase integration: PARTIAL

Calendar and coverage projections are exposed only through existing protected read-only surfaces. No production rollout, external activation or live PR path was added.

## Verification

- Focused Phase 1/provider suite after the final fixture correction: **5 files, 48 tests passed**.
- Full seeded Vitest run: **208 files passed, 3 skipped; 1,620 passed, 16 skipped, 19 TODO** before the final fixture correction. The only failure was the new coverage test using shorthand `gemini` after the implementation correctly adopted canonical `google-gemini`; the corrected focused suite is green. The full suite was not rerun after this test-only correction.
- Repository-wide TypeScript: **PASS** (`pnpm typecheck`).
- Repository-wide ESLint: **PASS**, zero warnings (`pnpm lint`).
- Production build: **PASS**, Next.js compiled and generated 87 static pages.
- PostgreSQL: **not run in this local worktree**; no database access was attempted.
- Hosted CI: **not run for this local branch**; no publication was authorized.

## Remaining blockers

1. Risk scoring and suppression need versioned append-only persistence, tenant/RLS policy and authorization tests.
2. PR compatibility needs exact head/base SHA evidence, changed-file acquisition, stale-result rejection and a separate future GitHub Checks write approval.
3. Calendar needs an explicit event/removal date model, provenance fields and pagination before broad customer exposure.
4. Existing migration IDs 024–027 remain unresolved; no new migration was added.
5. Live scheduler, provider sources, staging PostgreSQL, backup/restore, monitoring and GitHub journey remain unverified.

Production remains **NO-GO**.

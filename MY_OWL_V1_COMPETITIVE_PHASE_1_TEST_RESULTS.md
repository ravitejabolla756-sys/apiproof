# MY OWL V1 — Competitive Phase 1 Test Results

Date: 2026-12-01
Branch: `codex/v1-competitive-phase-1`

## Passed

| Check | Result | Evidence |
|---|---|---|
| Phase 1 + provider monitoring regression | PASS | 5 test files, 48 tests passed |
| Provider source refresh and parser suites | PASS | Existing 24 monitor tests plus 3 source-health tests passed within the focused run |
| Disabled-source behavior | PASS | Direct refresh test confirms no fetch after `enabled=0` |
| HTTP 304 freshness | PASS | Conditional refresh test confirms `unchanged` and healthy status |
| Date persistence/calendar projection | PASS | Structured effective date persisted and projected as overdue/scheduled evidence |
| Priority provider matrix | PASS | Discovery/review/monitor/template states are distinguished; canonical `google-gemini` ID used |
| PR advisory gate | PASS | Disabled by default; enabled mode remains write-free |
| Risk scoring policy | PASS | Deterministic score, band and factor explanations |
| Suppression policy | PASS | Workspace, role, reason and future-expiry checks |
| Repository TypeScript | PASS | `pnpm typecheck` |
| Repository ESLint | PASS | `pnpm lint`, zero warnings |
| Production build | PASS | `pnpm build`; Next.js build completed and 87 static pages generated |

The full seeded run reached **208 files passed, 3 skipped; 1,620 passed, 16 skipped and 19 TODO**, with one failure confined to the new priority-coverage test. That failure was a test fixture using shorthand `gemini`; the implementation and corrected focused test use the canonical repository ID `google-gemini`. The corrected 5-file focused rerun passed 48/48. A full rerun after this test-only correction remains pending.

## Not run / not established

- PostgreSQL tenant/RLS/grant/worker integration in this worktree: not run; no database access.
- Hosted GitHub Actions for this branch: not run; branch was not pushed.
- Live GitHub PR webhook, Checks API, OAuth, App installation, repository writes and worker journey: not run.
- Live provider-source fetches, cron delivery and alerting: not run.
- Backup/restore, rollback, monitoring and staging deployment: not run.

## Scope note

The successful local checks prove compilation and deterministic local contracts only. They do not replace hosted CI, disposable staging, real PostgreSQL evidence, live integration evidence or production approval.

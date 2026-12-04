# MY OWL V1 — Competitive Phase 3 Handoff

## Current work

The isolated `codex/v1-competitive-phase-3` worktree is based on Phase 2 checkpoint `d26e5ce54f500c792eaacc14f5c3b142630783fe`. COMP-17 implements bounded OpenAPI 3.0/3.1 comparison through provider file reads pinned to exact commit SHAs, validates path/blob evidence, reports parameter serialization changes and fails closed for unsupported or over-limit input. Thirteen contract tests and twelve GitHub provider tests pass; both affected package typechecks and targeted ESLint pass. Independent review follow-up is pending. See the progress report for scope and limitations.

## Immediate next steps

1. COMP-17 (`0e606c644181d9571880d8b56809278f0e8ae9b8`) and COMP-18 (`66a912d2`) are committed locally.
2. COMP-19 adds the bounded graph to the versioned `ApiProof.impact()` response; 34 focused tests pass. The independent reviewer confirmed the input bounds, reference integrity and edge semantics. Run final validation and commit locally.
3. COMP-20 is in progress, fixing source-file invalidation when a changed/new file has no baseline usage nodes. Then continue COMP-21 through COMP-24 with separate tests and commits.

## Security and release boundary

No push, pull request, deployment, production database operation, live GitHub write, billing activation, or external AI processing occurred. Phase 2 trusted worker tenant access remains blocked on a DB-owned job/lease-bound contract and migration-history evidence for IDs 024–027. Production remains **NO-GO**.

## COMP-19/20 checkpoint update — 2026-12-04

COMP-19 is committed as `3985b5df` with the previously recorded focused tests and reviewer follow-up. COMP-20 now invalidates all known compatibility results for changed/new supported source files, including `.pyi`, and rejects supplied indexes whose repository, SHA, or graph digest does not match. Deterministic compatibility ordering is covered. Validation passed: 10/10 focused tests, workspace `pnpm typecheck`, targeted ESLint, and diff check. See the progress report for commit identity and details.

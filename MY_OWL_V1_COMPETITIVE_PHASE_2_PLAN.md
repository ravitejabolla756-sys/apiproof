# MY OWL V1 — Competitive Phase 2 Plan

## Scope

Phase 2 continues from the local Phase 1 closure at `437939f0eec92a5657ce5283f71b1d07316144b5` on `codex/v1-competitive-phase-2`.

The implementation scope is the migration engine: reviewed versioned recipes, deterministic AST transformations, explicit AI assistance boundaries, isolated verification, before/after compatibility proof, review-only Draft PR preparation, and migration dashboard evidence.

## Architecture decision

The existing digest-bound `registry/patches/transformations.json`, TypeScript AST target resolver, patch validator/applicator, isolated workspace, sandbox orchestrator, red/green proof contract, proposal service, and dashboard are the source of truth. Phase 2 adds a thin versioned recipe and adapter boundary around them; it does not create a second registry, unrestricted source writer, live AI path, or alternate Draft PR flow.

## Safety invariants

- Compatibility evidence remains authoritative and deterministic.
- Recipes require a reviewed change, exact change digest, exact impact binding, static usage, and human review.
- Deterministic generation is the default.
- AI assistance is injectable only as a structured target-constrained model; it is unavailable unless explicitly supplied.
- Patches still pass the existing source-digest, syntax, redaction, scope, workspace, and verification gates.
- No source, GitHub repository, database, production service, billing provider, or external AI service is accessed by this phase.

## Local execution order

1. Resolve and validate the versioned recipe library.
2. Route migration verification through the explicit patch adapter.
3. Run focused migration, proof, and patching tests.
4. Run repository typecheck and lint.
5. Record gaps that require a disposable Docker/worker/GitHub environment.

# MY OWL V1 — Competitive Phase 2 Decision Log

## D1 — Reuse the reviewed transformation registry

Decision: derive versioned recipes from the existing reviewed change catalog and digest-bound transformation registry.

Reason: a second recipe source would permit drift between compatibility evidence and patch behavior.

## D2 — Keep deterministic generation as the default

Decision: `MigrationPatchAdapter` defaults to deterministic generation and the application verifier selects that mode explicitly.

Reason: Phase 2 must not turn an advisory model into compatibility authority or an unrestricted file writer.

## D3 — Keep AI assistance structured and optional

Decision: an AI-assisted adapter can receive only the already-authorized plan, targets, snippets, and instructions; no model is called unless a provider is injected explicitly.

Reason: customer source must not leave the controlled boundary and model output must remain subject to the existing patch validator.

## D4 — Bind red/green verification to analyzed snapshots

Decision: the migration verifier must derive before/after proofs from the exact source and patched snapshots and call `evaluateRedGreenVerification`; caller-supplied completeness assertions are not accepted.

Reason: a missing post-patch finding is not proof that all affected operations were removed. Completeness is bound to the reviewed recipe, source tree inventory, retrieved files, dependency versions, analyzer diagnostics, and exact commit.

## D6 — Treat analyzer scope limitations as incomplete evidence

Decision: record documented TS/JS analyzer limitations separately from unresolved blockers, but do not produce complete evidence while those limitations could hide a relevant operation.

Reason: dynamic module behavior and the lack of whole-program analysis can leave affected operations undiscovered. The pipeline must remain unavailable until a recipe-scoped analyzer can rule them out.

## D8 — Bind completeness evidence to the resolved recipe

Decision: the red/green evaluator requires the live verifier's resolved recipe ID and rejects a snapshot that names another recipe as `VERIFICATION_INCOMPLETE`.

Reason: evidence must not be allowed to define its own required scope or claim a different reviewed migration than the one authorizing the patch.

## D5 — Preserve the worker proposal blocker

Decision: do not weaken the production worker authorization check.

Reason: the worker path currently calls proposal creation without the session/database context that production proposal authorization requires. Passing a synthetic session or bypassing the check would violate the security boundary.

## D7 — Bind worker tenant access to the claimed database job

Decision: do not authorize worker tenant access through arbitrary user/workspace GUCs or a generic worker-membership bridge. Use narrow database-owned operations that derive scope from a locked active job and validate requester, workspace, lease, and state transitions.

Reason: the worker identity bridge authenticates a worker database role but does not itself constrain which tenant the worker can access. The current candidate RLS policy requires a user session. Migration history 024–027 is unresolved, so the candidate SQL remains unregistered until authoritative migration evidence exists.

## D9 — Preserve catalog change IDs in recipe identities

Decision: allow underscores in the change-ID segment of versioned recipe identities, matching the existing catalog's identifier domain; provider IDs remain constrained and recipe resolution still checks the exact provider, change, and digest.

Reason: rejecting valid catalog identifiers caused an approved dynamic recipe construction path to fail schema validation before snapshot analysis. Normalization would alter canonical identifiers, so the schema preserves the exact catalog change ID.

## D10 — Separate proposal authorization tests from outcome persistence tests

Decision: tests for durable Slack outcome reconciliation seed only the identity-bound persistence contract. Proposal authorization continues to require a digest-bound reviewed recipe and complete snapshot proof; missing evidence is asserted to stop before writes.

Reason: persistence behavior can be tested independently without manufacturing human approval or implying that test fixture data represents an executed migration.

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

## D4 — Do not claim production red/green verification yet

Decision: retain the existing `evaluateRedGreenVerification` contract and tests, but do not represent it as production evidence.

Reason: independent inspection found no production caller that reconstructs before/after compatibility proofs from the exact source snapshot. Wiring that gate requires the analyzer/worker evidence contract and a disposable execution environment.

## D5 — Preserve the worker proposal blocker

Decision: do not weaken the production worker authorization check.

Reason: the worker path currently calls proposal creation without the session/database context that production proposal authorization requires. Passing a synthetic session or bypassing the check would violate the security boundary.

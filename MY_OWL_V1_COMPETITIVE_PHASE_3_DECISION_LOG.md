# MY OWL V1 — Competitive Phase 3 Decision Log

## D1 — Keep OpenAPI comparison exact-source and fail closed

Compare only documents for the same repository and spec path, with an exact commit SHA recorded for each side. Accept OpenAPI 3.0/3.1 JSON or YAML within a 2 MiB bound, resolve local references only, and return incomplete evidence for external/cyclic/unresolved references, unsupported schema constructs, spec-version differences, and resource limits.

Reason: external resolution would introduce network and mutable-source behavior, while partial interpretation of OpenAPI schema semantics could miss breaking changes. `COMPLETE` therefore means the supported bounded subset was fully compared; `UNKNOWN` findings remain visible and require review.

## D2 — Require exact-commit blob evidence and fail closed on unmodeled shapes

Every contract source supplies both the Git blob hash computed from its bytes and the blob hash returned by an authoritative path lookup using the exact commit SHA. The comparator requires these hashes to match. Repository adapters remain responsible for making the authoritative lookup; the pure comparator does not claim to authenticate provider responses. Parameter serialization changes are emitted as `UNKNOWN`, while malformed operation/parameter/response shapes, reference siblings, unsupported schema semantics, and reached depth/node budgets make the comparison `INCOMPLETE`.

Reason: a valid commit-shaped string plus matching content hash alone does not prove that content existed at the claimed path/revision. Unmodeled or malformed input must not receive a complete compatibility result.

The public analyzer API exposes only the provider-backed comparison function. It requests each revision via `readFileWithMetadata(path, commitSha)`, checks the returned repository identity and path, and passes the provider's blob SHA with returned bytes into the comparator. The GitHub implementation uses the Contents API `ref` parameter with the requested commit SHA and requires returned path, blob SHA, encoding and content metadata. Legacy `readFile` behavior remains intact for existing scan flows.

## D3 — Keep reachability conservative when roots are unknown

TypeScript usage findings carry optional bounded function-level reachability evidence. Exported declarations and public/protected members of exported classes seed positive roots; explicit static references and callback/constructor relationships add edges. Module-level execution is not treated as a root until entrypoint selection is verified. Dynamic reflection/dispatch, CommonJS export assignments, incomplete snapshots, and graph limits force `UNKNOWN`; only a complete bounded graph with no path may produce `UNREACHABLE`.

Reason: dead-code conclusions can suppress compatibility findings, so unresolved roots and dynamic behavior must remain inconclusive rather than being interpreted as dead code.

## D4 — Bind API impact graphs to current analysis evidence

The `1.3` impact response includes a deterministic graph for repository, dependency, usage, finding and change nodes. Its digest binds the scan input and canonical change digest. Graph completeness follows scan and matching completeness and is cleared whenever preprocessing or expansion reaches a bound. Oversized arrays are rejected before sorting/copying.

Reason: a partial graph must not look like a complete impact explanation, and graph construction must remain bounded even before node expansion begins.

## D5 — Keep custom source monitoring operator-owned and review-only

Decision: custom provider sources require exact deployment host allowlisting, public DNS validation with address pinning, and a separate owner token; their generic parser output is globally review-only and cannot trigger Slack notifications, provider rescans, or repository rescans.

Reason: the shared source table has no workspace ownership model, and a generic source does not establish scanner applicability. Stable source IDs support multiple independent records for one provider without implying customer scope. The production fetch path pins HTTPS lookup to one validated DNS answer, rejects the full answer set if any address is non-public, preserves hostname-based TLS verification, and revalidates same-host redirects.

## D6 — Build monorepo maps from captured, complete snapshots

Decision: package discovery consumes caller-captured repository files and requires an explicit complete-snapshot assertion before it can return `COMPLETE`. It parses a bounded set of npm, Go, and Python manifests, emits local workspace edges only when identity is unambiguous, and returns `INCOMPLETE` for unsupported formats or evidence limits.

Reason: package managers and repository scripts must not execute during discovery. Local dependency relationships are useful only when supported manifest evidence proves them; unsupported ecosystems and malformed or truncated input must remain visible instead of silently appearing absent.

## D7 — Validate generated graph indexes once, caller indexes every time

Decision: when incremental planning builds an index from its already validated graph, it does not recompute that graph digest for a redundant self-comparison. Any caller-supplied index still must match the graph repository ID, baseline SHA, and digest.

Reason: constructing an index from a validated graph establishes its provenance within the same call. Rehashing it immediately adds no protection. External/reused indexes remain untrusted and retain the complete stale/cross-repository check.

## D8 — Carry source completeness into integrated scans and keep migration verification fail closed

Decision: GitHub tree truncation metadata is required for a complete productization snapshot. Source and dependency files for supported analyzers are collected under existing bounds; missing metadata defaults to incomplete. Productization and workspace discovery consume that evidence, and persisted package graphs remain bounded and explicitly truncated when the projection cannot hold the full graph. In-memory analysis reads only the already sanitized snapshot files for manifests and lockfiles.

Dynamic change IDs may contain `_` because the stable provider parser emits that character; recipe IDs remain constrained to safe path segments and reject traversal. Do not remove the migration verifier's static-analysis limitation guard. The current analyzer caveats do not yet provide recipe-specific proof that all affected operations are ruled out; until such evidence exists, migration proposals remain unavailable even when tree retrieval is complete.

Reason: completeness must be end-to-end and evidence-based. A provider tree marked complete alone does not prove analyzer scope, dependency identity, or absence of unsupported affected operations.

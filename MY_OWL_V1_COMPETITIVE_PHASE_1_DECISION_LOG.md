# MY OWL V1 — Competitive Phase 1 Decision Log

## 2026-12-01 — reuse existing provider intelligence

Decision: extend the existing provider monitor, adapters, source health and reviewed-rule queue instead of creating a second registry or fetch pipeline.

Reason: the repository already has bounded official fetching, 19 monitored sources, parser-specific evidence, content fingerprints, human review and rescan queues. A parallel pipeline would create conflicting source-of-truth behavior.

## 2026-12-01 — retain review-only source boundary

Decision: source changes remain evidence/candidates and never become production compatibility rules automatically.

Reason: provider text and parser output do not establish exact package, version, operation or call-site applicability without bounded human evidence.

## 2026-12-01 — persist dates in existing entry fields

Decision: populate existing `published_at` and `effective_at` fields from validated structured payload dates during refresh.

Reason: it enables an evidence-backed calendar without inventing dates or adding a migration. `removalAt` is currently mapped to `effective_at`; a future migration must separate those semantics after migration history is reconciled.

## 2026-12-01 — correct disabled and conditional-fetch semantics

Decision: explicit disabled sources are skipped, and HTTP 304 is handled before generic redirect processing while refreshing success freshness.

Reason: the prior behavior could fetch a disabled source, classify a valid 304 as `SOURCE_REDIRECT_WITHOUT_LOCATION`, and falsely mark a healthy source due.

## 2026-12-01 — fail the scheduler on partial refresh failure

Decision: return HTTP 503 when one or more provider refreshes fail, while retaining the per-provider result body.

Reason: the existing scheduler uses `curl --fail-with-body`; HTTP 207 does not fail that job, so a partial monitoring outage could look successful.

## 2026-12-01 — advisory-only PR compatibility

Decision: add only an offline projection gated by `APIPROOF_ENABLE_GITHUB_PR_COMPATIBILITY=false`.

Reason: exact PR head/base evidence, changed-file acquisition, webhook integration, GitHub Checks permissions and idempotent write behavior are not independently verified. No live GitHub write is authorized.

## 2026-12-01 — policy-only risk and suppression

Decision: add deterministic pure policies and tests, not persistence or routes.

Reason: production-grade persistence requires new append-only assessment/suppression/event tables, RLS, worker identity and reconciliation of migration IDs 024–027. Adding those without authoritative database evidence would be unsafe.

## 2026-12-01 — canonical Gemini identity

Decision: use `google-gemini`, the repository’s canonical discovery provider ID, in the priority matrix.

Reason: reporting `gemini` would falsely classify the existing discovery catalog as missing.

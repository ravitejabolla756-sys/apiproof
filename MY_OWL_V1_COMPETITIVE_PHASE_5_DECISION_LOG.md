# MY OWL V1 Competitive Phase 5 Decisions

## Reuse the workspace boundary

Organization workflows use existing workspaces and membership roles. Authorization is checked for the current actor and workspace in the same transaction as protected reads or writes. The source or a CODEOWNERS match does not confer access.

## Separate coordination from evidence

Campaign actions coordinate work. Repository impact comes from a completed scan tied to its full commit SHA and the reviewed provider change. Historical evidence stays attached to its source. Plans, patches and queued work do not establish a verified resolution.

## Stage database changes safely

Propose additive schema independently of the migration ledger. Exercise the local implementation with disposable SQLite fixtures. PostgreSQL deployment requires an approved schema baseline, grants and policy validation.

## 2026-12-05 decisions

- Keep campaign, finding-workflow, notification-preview and usage-event schemas additive and SQLite-only in this checkpoint to avoid an unreviewed migration collision.
- Require exact scan SHA, complete analysis, complete evidence coverage and post-patch verification before campaign resolution; queued or partial work is never VERIFIED.
- Keep real notification delivery, live GitHub writes and paid checkout outside this implementation path.
- Keep finding-workflow PostgreSQL execution explicitly unavailable until schema, grants, RLS and trusted worker context are independently approved.

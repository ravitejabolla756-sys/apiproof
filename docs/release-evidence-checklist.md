# MY OWL V1 Release Evidence Checklist

Status: preparation only. No live, staging, production, or existing-database operation is authorized by this document.

2026-12-07 update: the older LOCAL_BLOCKED and unavailable-history statements below are superseded by the latest checkpoint in `MY_OWL_V1_RELEASE_PROGRESS_2026-12-07.md`. Disposable PostgreSQL is operational; owner-authorized historical schema/ledger inspection and catalog-derived upgrade rehearsal completed. Production acceptance remains blocked by nullable repository ownership, ambient grants/runtime-role reconciliation, real-data recovery evidence, staging acceptance and final regression/hosted-CI gates. No live database changes were made.

## PostgreSQL RLS, grants, and tenant isolation

Required evidence:

- Approved disposable PostgreSQL endpoint, engine/version, sanitized migration ledger, and schema provenance.
- Separate application, migrator, read-only, and administrative role identifiers.
- `pg_class.relrowsecurity` and `relforcerowsecurity` for every tenant-owned table.
- `pg_policies` definitions with roles, `USING`, and `WITH CHECK` expressions.
- Effective grants, role memberships, inheritance, `rolbypassrls`, and schema privileges.
- A documented transaction-scoped tenant context mechanism used by the application, workers, and administrative paths.
- Cross-tenant SELECT/INSERT/UPDATE/DELETE/function-call negatives, including after membership revocation and invitation invalidation.
- Pool reuse tests proving tenant context cannot leak between connections or transactions.

Safe procedure:

1. Restore an owner-approved disposable database copy into an isolated PostgreSQL destination.
2. Run `docs/migration-history-evidence.postgres.sql` and `docs/sec-02-postgres-grants.sql` with approved read-only roles.
3. Compare the sanitized results with the integration schema and migration identities.
4. Only after the owner approves the tenant-context contract, add a new forward-only RLS/grants migration with a unique identity.
5. Run role-isolation and concurrency tests against the disposable destination, then obtain review approval.

Current result: **HOSTED_TEST_READY / LOCAL_BLOCKED**. This host has no `psql` or PostgreSQL service, and Docker Desktop's Linux engine is stopped. The focused suite therefore reports 1 skipped file, 6 skipped tests, and 1 explicit TODO locally. `.github/workflows/ci.yml` now provisions an ephemeral PostgreSQL 17.2 service with test-only credentials and runs the suite under a 15-minute timeout. A hosted run is still required before any PostgreSQL acceptance claim. The schema-grounded tenant objects are `workspace_members`, `github_installations`, `github_scan_requests`, `repositories`, `scans`, `findings`, `migrations`, `pull_requests`, `workspace_subscriptions`, `workspace_usage`, `billing_webhook_events`, and the organization/revocation/notification extension tables.

## Migration reconciliation 024–027

Required evidence:

- Complete `_apiproof_migrations` rows with IDs, names, and timestamps from fresh, Member 1 legacy, Member 2 legacy, and mixed-history databases.
- Schema fingerprints for every object introduced by the conflicting identities.
- Evidence of partial application, manual changes, missing tables, indexes, constraints, and applied provenance.

Safe procedure:

1. Collect ledger and schema metadata only from approved isolated copies.
2. Match historical identity by ID, name, and schema fingerprint.
3. Accept only exact known identities; fail closed on ambiguity or conflicts.
4. Preserve applied IDs and append new unique IDs only after the highest verified history.
5. Test fresh and legacy upgrades before any existing-database operation.

Current result: **BLOCKED**. Synthetic migration tests pass, but authoritative database-history evidence is unavailable.

## Hosted CI

Required evidence:

- A hosted run of install, dependency audit, lint, typecheck, provider validation, Vitest, build, and release-manifest checks.
- Branch-protection required checks and fork/PR secret-boundary review.

Safe procedure: push only after owner approval, inspect the hosted run, and do not expose production secrets to untrusted pull requests.

Current result: **LOCAL_READY / HOSTED_PENDING**. CI contract tests and local equivalents pass.

## Backup, restore, staging, and rollback

Required evidence:

- Owner-approved backup source and disposable restore destination.
- Backup manifest, encryption/key ownership, migration ledger, grants, tenant-isolation checks, elapsed restore time, and observed data loss.
- Staging deployment approval, health path, rollback owner, rollback window, and retained evidence location.

Safe procedure: use the existing dry-run scripts first; execute only against explicitly approved disposable resources. Never use production or staging URLs by default.

Current result: **BLOCKED**. Dry-run scripts take no actions and correctly report missing approvals.

## Provider and legal gates

Required approvals:

- GitHub App permissions, webhook sandbox, replay/deduplication evidence, and repository authorization.
- Billing provider, merchant/tax/currency policy, sandbox credentials, webhook contract, and lifecycle policy.
- Email provider, verified sender/domain, templates, bounce handling, retry policy, and retention.
- AI provider, structured-output contract, cost ceiling, data-handling policy, timeout/retry policy, and human-review boundary.
- Monitoring provider, redaction, retention, alert thresholds, escalation owners, and incident evidence location.
- Legal retention, export, deletion, and final-owner/account policy approval.

Current result: **BLOCKED_EXTERNAL**. Local adapters and fixtures do not constitute provider, legal, or production acceptance.

## Final security acceptance

Required evidence:

- All 53 task statuses reconciled to executable evidence.
- Migration, PostgreSQL, authorization, browser/accessibility, provider, backup/restore, staging/rollback, monitoring, and legal gates passed.
- Named owner signoffs and a reproducible release-candidate commit.

Current result: **NO-GO**. `security:release:audit` reports 10 accepted tasks and 43 unresolved tasks; production-verified count is zero.

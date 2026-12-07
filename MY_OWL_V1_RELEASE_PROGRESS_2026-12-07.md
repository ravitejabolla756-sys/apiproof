# MY OWL V1 release progress

Evidence date 2026-12-07 (Asia/Calcutta). Production decision **NO-GO**.

## Verified release source

- Branch `codex/v1-final-competitive-release`. At recovery, the clean local worktree and `git ls-remote origin refs/heads/codex/v1-final-competitive-release` both resolved to `df07fe5e4525848ab455d693d6611562540a18d9`.
- [CI #104](https://github.com/ravitejabolla756-sys/apiproof/actions/runs/47683376944) is for that exact SHA. Build & Test, PostgreSQL tenant security, and PostgreSQL migration rehearsal all returned success. Configuration preserves push CI for this release branch, read-only permissions and separate PostgreSQL 17.2 service jobs.
- Feature inventory and unresolved operating gates remain in `MY_OWL_V1_FINAL_COMPETITIVE_FEATURE_INVENTORY.md`, `MY_OWL_V1_COMP50_FINAL_INTEGRATION_REPORT.md`, and `MY_OWL_V1_FINAL_COMPETITIVE_RELEASE_BLOCKERS.md`. Existing feature checkpoints remain intact.
- Evidence directory `C:\Users\bolla\MY-OWL-RELEASE-EVIDENCE`. `Get-FileHash -Algorithm SHA256` confirmed `fresh-postgres-baseline.txt` as `916252778BB88A05AA998DD239D2257694EC500ABC28D7D72F0D43D06359A670`. The export contains 26 ledger records and 452 column records. Retain it as the immutable fresh baseline.

## Task status

| Task | Status | Evidence, changes and next gate |
| --- | --- | --- |
| A — Recover checkpoint | VERIFIED PASS | Branch, clean start, local/remote SHA, CI jobs and baseline hash verified above. |
| B — Migration source investigation | COMPLETED | `git grep`, `git log --all -G`, and source inspection identified competing identities and database initialization behavior. See below. |
| C — Historical schema audit | BLOCKED | Auto-review rejected opening the Supabase SQL editor because it could access production under earlier restrictions. `docs/postgres-release-metadata.sql` supplies a repeatable read-only catalog export. Historical metadata import requires a sanitized export or an approved read-only connection to the confirmed project. |
| D — Historical restore environment | PENDING | Disposable PostgreSQL 17.2 and a verified synthetic restore are available. The actual historical schema-only dump, role definitions and ledger are required to build a faithful historical fixture. |
| E — Forward-only reconciliation | IN PROGRESS | Added a synthetic upgrade regression in `tests/postgres-migration-rehearsal.integration.test.ts`. No migration registration decision or SQL remediation is justified until the historical definitions are compared and the actual upgrade runs. |
| F — Historical upgrade | BLOCKED | Synthetic upgrade applied five pending migrations, reran with zero pending, and preserved prior ledger rows and user/OAuth rows. Historical compatibility and tenant data preservation require the real schema and equivalent roles. |
| G — Release validation | IN PROGRESS | Local PostgreSQL 19/19 across three files. Focused migration, bootstrap and recovery checks 31/31 across five files. Production audit at low severity returned zero known vulnerabilities. The remaining worktree checks are tracked below. |
| H — Manifest and evidence | IN PROGRESS | This checkpoint and the catalog SQL are prepared. Candidate SHA and complete release manifest depend on remaining validation and authorization. |
| I — Hosted CI | IN PROGRESS | The three required jobs passed on the published SHA. The synthetic regression uses the existing rehearsal job. A new commit needs separate push authorization and a new exact-SHA run. |
| J — Staging | BLOCKED | Vercel shows `my-owl-staging` as a separate project with SSO protection. Its latest deployment record is canceled. Separate database, credentials, integration callbacks, sandbox billing and scheduler isolation require confirmation before use. |
| K — Workers and scheduler | IN PROGRESS | PostgreSQL worker identity tests passed. Job/lease-bound database operations and hosted role provisioning remain open. The scheduler uses a repository variable and signed worker requests. The configured target and isolation must be verified before dispatch. |
| L — Live acceptance | PENDING | Isolated credentials and test identities are required for GitHub and Google login, GitHub App scans and proposals, Slack, email and billing. Local checks and synthetic provider tests supply regression evidence. |
| M — Recovery | IN PROGRESS | Local synthetic dump/restore passed. Existing Supabase backup availability, PITR, restore target and rollback rehearsal require owner evidence. |
| N — Launch | AUTHORIZATION REQUIRED | Finish the technical gates below, then obtain explicit approval to publish or merge and separately authorize migration and deployment. |

## Migration investigation

- Current registry ships 001–023 and 027–029. The ledger guard in `migrator.ts` validates identities before running migration bodies and holds a transaction-scoped advisory lock in PostgreSQL. Its optional schema evidence in `migration-compatibility.ts` is an object inventory check. The runtime call passes ledger identities and does not establish schema-definition parity.
- History contains alternative registrations. At 024, `dfc3c24d` registered workspace invitations/audit and `5d8af759`/ `e0c471ad` registered email verification on other development history. At 025, `0d4b9d4c` defined audited finding lifecycle and `ac86b30c` defined notification preferences. At 026, `f4476bcd` defined finding resolution evidence and `32931294` defined the email delivery ledger. At 027, `1306c00a` defined Slack scan-failure delivery and `38468fbe` registered durable member revocation. `a865acbb` recorded competing identities. Compare any eventual export by ID, exact name, and schema definition.
- 022/023 create OAuth objects with `IF NOT EXISTS`, add indexes, enable RLS and revoke access from broader roles. Compatible existing objects can be preserved while the real migrator records 022/023. Object name alone cannot prove compatibility. The source and prior historical inventory do not prove how the historical OAuth tables were created.
- `email_verification_codes` is the OTP schema initialized by the SQLite path in `db/index.ts`. The current application email verification service uses `email_verification_tokens` from candidate migration 024, which is explicitly unregistered. Its presence in a standalone regression does not provision it in deployed PostgreSQL. The authentication routes still expose the email-verification path. Confirm the deployed email path and historical schema before proposing a forward-only table/state migration. Preserve the historical codes table and avoid copying, repurposing or logging its rows.
- The reported historical 001–021 identity match and differences in OAuth, email and five risk/revocation tables are working inputs from the owner. They have not been re-exported in this run.

## Verified local recovery

An isolated Docker PostgreSQL 17.2 container, `myowl-goal-validation-20261207`, held the fresh source and a separate empty restore database. A seeded development fixture was disabled. The real migrator applied 26 records, the rerun returned zero, and the catalog contained 45 application tables. After inserting one synthetic user marker, `pg_dump --format=custom` and `pg_restore --exit-on-error --single-transaction` succeeded. The metadata export matched across 1,192 catalog and ledger records after excluding the database identity and volatile estimated counts. The restored marker matched exactly once.

| Evidence file in the release evidence directory | SHA-256 |
| --- | --- |
| `df07fe5e-synthetic-backup-20261207.dump` | `3552A1639367BC5B586C8EDD21E97465B822934718241B130C9A583A60A3D8CB` |
| `df07fe5e-synthetic-restore-catalog-20261207.txt` | `14CCB11D62BA8DFFEC12225FECEFA2F280EC03D76B709E82313D5271B05D64EF` |

The additional synthetic upgrade ran on `myowl-goal-regression-20261207`. Its fixture replays registered 001–021 migration bodies, provisions compatible OAuth objects without ledger entries, and seeds synthetic user/OAuth rows. A deliberately incompatible GitHub OAuth fixture caused PostgreSQL error 42703 and the migrator rolled back to the unchanged ledger. After fixture repair, 022, 023 and 027–029 applied. A second run applied zero. All fixture changes were rolled back by the test harness. The historical Supabase upgrade remains separately required.

## Local verification commands

| Check | Observed result |
| --- | --- |
| `pnpm exec vitest run --no-file-parallelism` for the three PostgreSQL integration files | 19 passed. PostgreSQL 17.2 on a guarded loopback database. |
| Focused migration compatibility, transaction safety, staging bootstrap, and SEC-10/SEC-17 contracts | 5 files and 31 tests passed. |
| Focused worker HMAC, verification runtime, scan queue, provider rescan, digest and CI contract | 6 files and 51 tests passed. These suites include controlled fixtures and mocked transports. |
| `pnpm typecheck` and `pnpm lint` | Both passed. Typecheck and targeted ESLint passed after the integration test was added. |
| `pnpm audit:prod` and `pnpm audit --prod --audit-level=low` | Both returned zero known vulnerabilities at execution time. |
| `pnpm providers:validate:all` and `pnpm providers:validate:multi` | Both passed. Registry evidence includes 19 monitored providers, 62 discovery providers, 50 reviewed rules and 50 foreign-provider cases. |
| `pnpm security:postgres:static` | Passed, static-only. |
| `pnpm build` | Passed with Windows filesystem permission. Next.js generated 101 pages and the CLI and VS Code bundles built. The first attempt failed in the sandbox with `EPERM` on a generated directory. |
| Redacted offline Gitleaks v8.24.3 | Zero matches in the three changed files. The release-tree scan exited 1 with 22 pre-existing matches. Reviewed categories include provider documentation URLs, test-only secret fixtures, a PEM in the async scan-worker test, and a setup-guide example. Whole-tree secret acceptance remains open. |

## Historical export and release gates

1. Confirm the provider project against the deployed application without exposing its connection string. Use `postgres-release-metadata.sql` on an approved read-only connection. Save catalog output outside Git and hash it. Obtain a reviewed schema-only dump of the application schemas with a compatible `pg_dump` client over a direct or supported session connection. Export only migration ledger records separately. Review routines, defaults, options and ACLs for sensitive values before copying evidence. The metadata SQL fingerprints expressions and reports table estimates to avoid exporting live row values.
2. Restore the reviewed schema into a separate disposable PostgreSQL instance with matching roles and relevant extensions. Apply the exported ledger only to that fixture and add synthetic data. Compare PostgreSQL catalog metadata, run the real migrator twice, and exercise upgrade rollback, tenant authorization and provider behaviors. If definitions differ, design an additive, forward-only change and a collision regression for the observed state.
3. Verify the isolated staging project, database and least-privilege roles. Establish a protected staging origin and stage-only credentials for GitHub and Google OAuth, GitHub App with test installation and webhook, Slack with test workspace/channel, email with a test recipient and provider, and billing sandbox. Keep live GitHub writes, customer notifications and billing activation out of staging. Verify health endpoints and alerts, worker HMAC and independent database identity. Confirm staging scheduler targets and signing keys before dispatch.
4. Reconcile application and worker database authorization. Verify scan ownership, migration verification and status reads, provider changes/rescan and scheduled enqueue, Slack delivery and interactions, and retry, lease expiry, recovery, deduplication and health monitoring. Role authorization tests do not replace the job-and-lease-bound worker context described in `docs/verification-worker.md`.
5. Obtain the provider backup/PITR evidence and perform an isolated restore with measured RPO/RTO and integrity checks. Record the prior app deployment reference and confirm old-code/schema compatibility for application rollback. Preserve the ledger and use an approved forward fix where rollback would lose data. Reference `docs/sec-10-backup-restore-rehearsal.md` and `docs/sec-17-staging-rollback-decision.md`.
6. Require hosted CI for the final source SHA and stage the exact artifact. Complete the staging integration journey, monitoring and security acceptance. After explicit production authorization, verify backup and identity, run the approved migration in a bounded window, deploy the verified artifact, run health/login/scan smoke checks, and observe worker and scheduler health. Stop or roll back the application if acceptance thresholds fail and follow the tested recovery procedure.

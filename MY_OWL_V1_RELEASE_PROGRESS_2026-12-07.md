# MY OWL V1 release progress

Evidence date 2026-12-07 (Asia/Calcutta). Production decision **NO-GO**.

## Latest authorized verification checkpoint

This section supersedes the earlier blocked historical-inspection and pending-build statuses below. Application source HEAD is `1c978dd97941b0c91387fb37193664f3e5269dea`; subsequent changes in this checkpoint are documentation only. No publication or live configuration/database mutation occurred.

- Read-only schema and ledger inspection of the confirmed Supabase project completed after renewed owner authorization. PostgreSQL 17.6 has 41 public tables, 398 columns, 142 constraints, 120 indexes, zero public policies and ledger identities 001–021. No application rows were read or exported.
- The catalog-derived disposable PostgreSQL 17.2 rehearsal applied 022, 023, 027, 028 and 029 with the real adapter/migrator. All 21 prior ledger identities and timestamps and a synthetic user marker were preserved; the resulting ledger contains 26 entries and rerunning applies zero. Historical IDs were not rewritten.
- The candidate tenant policy fails closed on the historical nullable `repositories.workspace_id`. After enforcing NOT NULL only on the empty disposable repository fixture, the candidate body executed twice with 18 identical policies. Authorized access passed and cross-tenant writes, forged session context and missing-session access were denied. Candidate transaction delimiters were removed only to retain the enclosing rollback transaction.
- Eight historical tables grant broad access to `anon` and `authenticated`. A separate, unregistered review proposal reproduced all 16 role/table SELECT exposures, denied all 16 after revocation, denied both roles access to a future table and executed twice successfully. All rehearsal changes rolled back. This does not authorize applying the proposal; runtime roles and Data API consumers need review.
- Actual source catalog, roles, memberships, schema ACLs, defaults and extension metadata were captured. Managed Supabase roles/extensions are not fully reproduced locally. Source 17.6 versus target 17.2 and synthetic-only data are explicit limits; this is not production data-preservation or backup acceptance.
- Vercel saved-setting readback confirmed both candidate branches suppressed on `apiproof` and `apiproof-c2ut`, `exit 0` on `my-owl-staging`, and Git disconnected on `apiproof-9ohu`. Repository configuration has no Ignored Build Step override. No settings were changed.
- Exact-source production build passed with 101 pages and the VS Code bundle. The first full Vitest run was resource-contended and reported 235 files passed, 3 failed, 4 skipped; 1,799 tests passed, 3 failed, 26 skipped, 19 TODO. A final full rerun was stopped after repeated worker-termination and timeout failures under the constrained host; it did not produce a terminal Vitest summary. The observed failing suites pass in isolation: onboarding 20/20, password-reset plus competitive-foundations 14/14, and phase-2, evaluation, compatibility-export and proposal-baseline 44/44. Full regression still requires a clean-host or hosted-CI terminal pass.
- Evidence and the source-only release manifest are in `C:\Users\bolla\MY-OWL-RELEASE-EVIDENCE`. Manifest eligibility is not launch authorization. Historical recovery with real data, ownership reconciliation, least-privilege runtime roles, isolated staging infrastructure, hosted worker/scheduler acceptance and exact-candidate hosted CI remain gates.
- Follow-up: Vercel API returned zero deployment records for the exact candidate SHA across all four projects. The focused onboarding suite passed unchanged, 20/20 in 130.41 seconds. The running full retry has also reported password-reset and competitive-foundations failures; terminal diagnostics are still pending. Host telemetry recorded 477,060 KiB free physical memory out of 16,373,112 KiB, a potential resource constraint rather than a proven failure cause. No unrelated processes were stopped and no timeout was increased.
- The expanded metadata query is statically valid and runtime-validated in the disposable rehearsal: 1,652 rows across schema ACLs, roles, memberships, default ACLs, ledger, relations, constraints, policies and grants. The rehearsal still preserved 26 ledger rows, applied zero on rerun, passed tenant and privilege checks, and rolled back all changes. A PostgreSQL cast ambiguity found during validation was corrected in `docs/postgres-release-metadata.sql`.


## Verified release source

- Branch `codex/v1-final-competitive-release` is locally at `1c978dd97941b0c91387fb37193664f3e5269dea`; `origin` still points to the older published `df07fe5e4525848ab455d693d6611562540a18d9`. The worktree contains only the four documented evidence/report edits.
- [CI #104](https://github.com/ravitejabolla756-sys/apiproof/actions/runs/47683376944) passed for the older `df07fe5e`; it is not evidence for the current local candidate. The workflow supports direct push CI on this release branch with read-only permissions and separate PostgreSQL 17.2 service jobs. Publication and exact-SHA CI remain pending.
- Feature inventory and unresolved operating gates remain in `MY_OWL_V1_FINAL_COMPETITIVE_FEATURE_INVENTORY.md`, `MY_OWL_V1_COMP50_FINAL_INTEGRATION_REPORT.md`, and `MY_OWL_V1_FINAL_COMPETITIVE_RELEASE_BLOCKERS.md`. Existing feature checkpoints remain intact.
- Evidence directory `C:\Users\bolla\MY-OWL-RELEASE-EVIDENCE`. `Get-FileHash -Algorithm SHA256` confirmed `fresh-postgres-baseline.txt` as `916252778BB88A05AA998DD239D2257694EC500ABC28D7D72F0D43D06359A670`. The export contains 26 ledger records and 452 column records. Retain it as the immutable fresh baseline.

## Task status

| Task | Status | Evidence, changes and next gate |
| --- | --- | --- |
| A — Recover checkpoint | VERIFIED PASS | Branch, clean start, local/remote SHA, CI jobs and baseline hash verified above. |
| B — Migration source investigation | COMPLETED | `git grep`, `git log --all -G`, and source inspection identified competing identities and database initialization behavior. See below. |
| C — Historical schema audit | VERIFIED READ-ONLY | Authorized catalog inspection completed for schema and ledger only: PostgreSQL 17.6, 41 public tables, ledger 001–021, roles, memberships, ACLs, defaults and extensions. No application rows were read or exported. |
| D — Historical restore environment | VERIFIED SYNTHETIC | Isolated PostgreSQL 17.2 restore and application smoke evidence exist. Production backup/PITR and real-data recovery remain unverified. |
| E — Forward-only reconciliation | VERIFIED SYNTHETIC / PENDING HOSTED | The real migrator applied 022, 023, 027–029 after preserving 001–021, then applied zero on rerun. Historical 024–027 reconciliation remains a review gate. |
| F — Historical upgrade | PENDING EXTERNAL | Synthetic upgrade and tenant preservation checks pass. A faithful isolated copy with approved data-preservation evidence and managed-role parity is still required. |
| G — Release validation | PARTIAL | TypeScript, ESLint, production build, static security, PostgreSQL suites and focused regressions pass. Full Vitest had 1,799/1,802 tests pass in the first run; the clean rerun was stopped after repeated resource worker failures. Hosted exact-SHA CI remains required. |
| H — Manifest and evidence | PREPARED | Source-only manifest and evidence reports are updated. They do not authorize publication or launch. |
| I — Hosted CI | PENDING PUBLICATION | CI #104 is green only for `df07fe5e`; the current local SHA has not been pushed and has no hosted run. |
| J — Staging | BLOCKED | Vercel shows `my-owl-staging` as a separate SSO-protected project with a canceled latest deployment. The linked Supabase organization inventory shows only the production MY OWL project. An isolated staging database, credentials, integration callbacks, sandbox billing and scheduler target still require verification. |
| K — Workers and scheduler | IN PROGRESS | Scan, rescan, migration verification, and Slack updates bind to the active claim. The scheduler accepted signed requests on the restored synthetic database and rejected unsigned, stale and wrong-path requests. GitHub lists no repository or environment Actions variables, so the required hosted `MY_OWL_APP_URL` target is absent. Hosted verification worker authorization, live Slack acceptance, and hosted scheduler dispatch remain open. |
| L — Live acceptance | PENDING | Isolated credentials and test identities are required for GitHub and Google login, GitHub App scans and proposals, Slack, email and billing. Local checks and synthetic provider tests supply regression evidence. |
| M — Recovery | BLOCKED_EXTERNAL | Timed synthetic restore and restored-application smoke passed. The production Supabase Free-plan dashboard reports no scheduled backups and no PITR. Before a release migration, approve and verify a production backup method and a protected isolated recovery rehearsal with measured recovery objectives. |
| N — Launch | AUTHORIZATION REQUIRED | Finish the technical gates below, then obtain explicit approval to publish or merge and separately authorize migration and deployment. |

## Migration investigation

- Current registry ships 001–023 and 027–029. The ledger guard in `migrator.ts` validates identities before running migration bodies and holds a transaction-scoped advisory lock in PostgreSQL. Its optional schema evidence in `migration-compatibility.ts` is an object inventory check. The runtime call passes ledger identities and does not establish schema-definition parity.
- History contains alternative registrations. At 024, `dfc3c24d` registered workspace invitations/audit and `5d8af759`/ `e0c471ad` registered email verification on other development history. At 025, `0d4b9d4c` defined audited finding lifecycle and `ac86b30c` defined notification preferences. At 026, `f4476bcd` defined finding resolution evidence and `32931294` defined the email delivery ledger. At 027, `1306c00a` defined Slack scan-failure delivery and `38468fbe` registered durable member revocation. `a865acbb` recorded competing identities. Compare any eventual export by ID, exact name, and schema definition.
- 022/023 create OAuth objects with `IF NOT EXISTS`, add indexes, enable RLS and revoke access from broader roles. Compatible existing objects can be preserved while the real migrator records 022/023. Object name alone cannot prove compatibility. The source and prior historical inventory do not prove how the historical OAuth tables were created.
- `email_verification_codes` is the legacy OTP schema. The current email verification service uses `email_verification_tokens`. The fresh PostgreSQL migrator leaves 024 unregistered. The separate application startup bootstrap invokes its schema installer when needed. A disposable fixture with a legacy codes table and an existing `users.email_verified_at` reproduced the incorrect startup guard: it skipped the missing token table. Checking the token table directly allows startup to create it with RLS and restricted grants. The regression preserves the legacy code row, verified timestamp, and ledger across two startup calls. Verify the actual historical definitions before any existing-database reconciliation.
- The reported historical 001–021 identity match and differences in OAuth, email and five risk/revocation tables are working inputs from the owner. They have not been re-exported in this run.

## Verified local recovery

An isolated Docker PostgreSQL 17.2 container, `myowl-goal-validation-20261207`, held the fresh source and a separate empty restore database. A seeded development fixture was disabled. The real migrator applied 26 records, the rerun returned zero, and the catalog contained 45 application tables. After inserting one synthetic user marker, `pg_dump --format=custom` and `pg_restore --exit-on-error --single-transaction` succeeded. The metadata export matched across 1,192 catalog and ledger records after excluding the database identity and volatile estimated counts. The restored marker matched exactly once.

| Evidence file in the release evidence directory | SHA-256 |
| --- | --- |
| `df07fe5e-synthetic-backup-20261207.dump` | `3552A1639367BC5B586C8EDD21E97465B822934718241B130C9A583A60A3D8CB` |
| `df07fe5e-synthetic-restore-catalog-20261207.txt` | `14CCB11D62BA8DFFEC12225FECEFA2F280EC03D76B709E82313D5271B05D64EF` |

The additional synthetic upgrade ran on `myowl-goal-regression-20261207`. Its fixture replays registered 001–021 migration bodies, provisions compatible OAuth objects without ledger entries, and seeds synthetic user/OAuth rows. A deliberately incompatible GitHub OAuth fixture caused PostgreSQL error 42703 and the migrator rolled back to the unchanged ledger. After fixture repair, 022, 023 and 027–029 applied. A second run applied zero. All fixture changes were rolled back by the test harness. The historical Supabase upgrade remains separately required.

A timed restore on `60d437d1` took 828 ms for `pg_restore` and 5,128 ms for database creation, restore and verification. The local built application was ready after 13,319 ms. Health reported a connected database, and the unsigned scheduler and unauthenticated repositories requests both returned 401. These measurements apply to the synthetic fixture.

| Evidence file in the release evidence directory | SHA-256 |
| --- | --- |
| `60d437d1-synthetic-recovery-timing.json` | `350FF564C57D7BD2C395559DB384831AC43A89D1B9C3A5BFA3906602A18EC776` |
| `60d437d1-restored-app-smoke.json` | `BF098355952E1B0728D6A36312500FC6893ECA6E3BBBA31635628E45F0CB8952` |

The `3cd0d0e0` production bundle in `.next` returned HTTP 200 for a signed scheduler request and 401 for unsigned, expired and wrong-path signatures. The populated synthetic fixture queued one rescan, preserved the active scan lease, and queued zero on repeat. The test used zero provider installations with provider writes disabled. An earlier Windows smoke loaded the older default `.next-release` output. The exact-bundle result supersedes that earlier evidence. The evidence file `3cd0d0e0-signed-scheduler-queue-smoke.json` has SHA-256 `A182BAEF3BBC101970662C2CD2DBB66B8862FC1892C9012A054EE15CCD38B360`. Hosted scheduler dispatch remains pending.

## Scan worker claim ownership

The existing worker could persist results, mark failure, or release a request after another worker reclaimed its expired lease. The local reproduction on `60d437d1` is in `60d437d1-scan-lease-repro.json` (SHA-256 `372A3FB8A489DBD41CC9FFBFF89CE7158DFC5546F67CE16E8C2E5E6E0FFAFF91`).

Writes now require the matching claim timestamp, incremented attempt number and an unexpired lease. The transaction guards initial scan creation and commits the final claim transition with downstream scan, finding and notification writes. Rescan requests for the same commit link to an in-progress scan and preserve its claim. Tests paused old and new attempts during source retrieval, then verified late success and late failure leave the current attempt unchanged. Both cases reproduced on the previous worker code. A rejected database projection rolls back the terminal transition before the current attempt records its sanitized failure. Existing PostgreSQL columns support this change.

The provider-rule and repository rescan queues now bind enqueue and failure transitions to the current unexpired claim. Reclaiming a job no longer lets an old provider lookup enqueue the wrong commit or overwrite the new attempt. PostgreSQL row locks keep the scan request and the rescan queue transition in one transaction. The isolated worker, scheduler, provider-monitor and Slack test set passed 120 tests across 11 files. The guarded PostgreSQL rehearsal also exercised both rescan queues against the actual PostgreSQL adapter.

## Migration verification claim ownership

Three regressions reproduced on `4848f2b7`. A replaced attempt could finish a new claim under the same worker ID, its late runtime failure could overwrite the migration state, and a repeated enqueue could reset the retry count of a pending job.

Each claim now uses a unique owner ID. Lease renewal, result and failure writes, patch evidence and local proposal persistence require the current claim. Short database transactions bind the active job and requester membership. New provider writes check the lease before dispatch, with existing deterministic draft reconciliation covering previously dispatched requests. Duplicate enqueue preserves the pending or processing job and retries reset terminal failures atomically.

The production worker guard still requires a database-owned authorization context. Live integration acceptance remains pending.

## Slack worker claim ownership

Three failures reproduced on `5bb661cb`. An expired notification attempt posted under a replacement claim with the same worker ID, an expired interaction could finish a replacement claim, and a provider-change delivery could stay in processing after its last pre-send lease expired.

Finding notifications, provider-change notifications, and interactions use a unique claim owner per attempt. Send intent requires an unexpired claim with no prior send intent. Delivery state and connection cooldown update together under that owner. Interactions guard renewal, migration binding, and completion. The provider-change worker marks an exhausted pre-send delivery terminal. These changes use the existing queue columns.

The five Slack suites passed 84 tests with mocked provider transport. The first worktree attempt passed 81 tests and hit three SQLite fixture foreign-key failures because it ran with default seeding suppressed. The repeat used the suite's standard synthetic fixtures. Workspace TypeScript, ESLint, the redacted Slack-diff Gitleaks scan, and Git whitespace checks passed.

## Local verification commands

| Check | Observed result |
| --- | --- |
| `pnpm exec vitest run --no-file-parallelism` for the three PostgreSQL integration files | 19 passed. PostgreSQL 17.2 on a guarded loopback database. |
| Focused migration compatibility, transaction safety, staging bootstrap, and SEC-10/SEC-17 contracts | 5 files and 31 tests passed. |
| Focused worker HMAC, verification runtime, scan queue, provider rescan, digest and CI contract | 6 files and 51 tests passed. These suites include controlled fixtures and mocked transports. |
| `pnpm test` at `60d437d1` | 238 files passed, 4 skipped. 1,789 tests passed, 23 skipped, 19 TODO. The successful retry used permission for loopback and temporary Windows junction fixtures after the initial sandboxed run failed. |
| Focused scan-claim, rescan handoff and worker regressions | 4 files, 43 tests passed on the targeted worker changes. |
| Updated migration and scan-claim rehearsal | 4 tests passed on PostgreSQL 17.2 with the guarded disposable target. |
| Rescan ownership and regression checks | 5 files and 48 tests passed in the release worktree. Both rescan queues also passed the four-test guarded PostgreSQL rehearsal. |
| `pnpm test` at `4848f2b7` | 238 files passed, 4 skipped. 1,794 tests passed, 24 skipped, 19 TODO. |
| `pnpm test` at `5bb661cbe6c15ddf8d9a0b2fae56068456766feb` | Exit 0. 238 files passed, 4 skipped. 1,798 tests passed, 25 skipped, 19 TODO. Elapsed 1,632.40 seconds. |
| Disposable PostgreSQL 17.2 at `5bb661cb` | 5 rehearsal, 14 tenant security, and 2 worker authorization tests passed. |
| `pnpm test` at `3cd0d0e029bc840793669f03debec9ab2a9cd13b` | Retry exited 0. 238 files passed, 4 skipped. 1,802 tests passed, 25 skipped, 19 TODO. The initial run had one CLI corpus timeout. The case passed in isolation and on the unchanged full retry. |
| Isolated PostgreSQL email bootstrap regression | The legacy fixture reproduced the missing token table. After the guard correction, all 6 rehearsal tests passed on disposable PostgreSQL 17.2. Targeted ESLint and the test TypeScript project passed. |
| Integrated email bootstrap validation | All 6 disposable PostgreSQL 17.2 rehearsal tests and 32 focused email, migration compatibility and safety tests passed. Static PostgreSQL checks, workspace TypeScript, ESLint and Git whitespace checks passed, with zero redacted Gitleaks findings in the patch. |
| Migration verification and proposal checks | 7 files and 85 tests passed in the release worktree. The guarded PostgreSQL 17.2 rehearsal passed five tests, including claim replacement, expiration and requester revocation. The two database-role denial and authorization tests passed on the disposable role fixture. |
| `pnpm typecheck` and `pnpm lint` | Both passed. Typecheck and targeted ESLint passed after the integration test was added. |
| `pnpm audit:prod` and `pnpm audit --prod --audit-level=low` | Both returned zero known vulnerabilities at execution time. |
| `pnpm providers:validate:all` and `pnpm providers:validate:multi` | Both passed. Registry evidence includes 19 monitored providers, 62 discovery providers, 50 reviewed rules and 50 foreign-provider cases. |
| `pnpm security:postgres:static` | Passed, static-only. |
| `pnpm build` | Passed with Windows filesystem permission. Next.js generated 101 pages and the CLI and VS Code bundles built. The first attempt failed in the sandbox with `EPERM` on a generated directory. |
| Redacted offline Gitleaks v8.24.3 | Zero matches in the three changed files. The release-tree scan exited 1 with 22 pre-existing matches. Reviewed categories include provider documentation URLs, test-only secret fixtures, a PEM in the async scan-worker test, and a setup-guide example. Whole-tree secret acceptance remains open. |
| Redacted tree and reachable-history review at `553907eb` | Reviewed all 22 tree findings and 28 history findings. They are synthetic test values, a non-decodable PEM fixture, documentation placeholders and provider catalog metadata. No verified credential was identified among the findings. See `553907eb-secret-scan-disposition.json` in the evidence directory. |
| `pnpm audit --prod --audit-level=low` at `553907eb` | Zero known production dependency vulnerabilities at execution time. The package manifests and lockfile match the published checkpoint. |

## Historical export and release gates

1. Confirm the provider project against the deployed application without exposing its connection string. Use `postgres-release-metadata.sql` on an approved read-only connection. Save catalog output outside Git and hash it. Obtain a reviewed schema-only dump of the application schemas with a compatible `pg_dump` client over a direct or supported session connection. Export only migration ledger records separately. Review routines, defaults, options and ACLs for sensitive values before copying evidence. The metadata SQL fingerprints expressions and reports table estimates to avoid exporting live row values.
2. Restore the reviewed schema into a separate disposable PostgreSQL instance with matching roles and relevant extensions. Apply the exported ledger only to that fixture and add synthetic data. Compare PostgreSQL catalog metadata, run the real migrator twice, and exercise upgrade rollback, tenant authorization and provider behaviors. If definitions differ, design an additive, forward-only change and a collision regression for the observed state.
3. Verify the isolated staging project, database and least-privilege roles. Establish a protected staging origin and stage-only credentials for GitHub and Google OAuth, GitHub App with test installation and webhook, Slack with test workspace/channel, email with a test recipient and provider, and billing sandbox. Keep live GitHub writes, customer notifications and billing activation out of staging. Verify health endpoints and alerts, worker HMAC and independent database identity. Confirm staging scheduler targets and signing keys before dispatch.
4. Reconcile application and worker database authorization. Verify scan ownership, migration verification and status reads, provider changes/rescan and scheduled enqueue, Slack delivery and interactions, and retry, lease expiry, recovery, deduplication and health monitoring. Role authorization tests do not replace the job-and-lease-bound worker context described in `docs/verification-worker.md`.
5. Obtain the provider backup/PITR evidence and perform an isolated restore with measured RPO/RTO and integrity checks. Record the prior app deployment reference and confirm old-code/schema compatibility for application rollback. Preserve the ledger and use an approved forward fix where rollback would lose data. Reference `docs/sec-10-backup-restore-rehearsal.md` and `docs/sec-17-staging-rollback-decision.md`.
6. Require hosted CI for the final source SHA and stage the exact artifact. Complete the staging integration journey, monitoring and security acceptance. After explicit production authorization, verify backup and identity, run the approved migration in a bounded window, deploy the verified artifact, run health/login/scan smoke checks, and observe worker and scheduler health. Stop or roll back the application if acceptance thresholds fail and follow the tested recovery procedure.

# MY OWL V1 Competitive Phase 5 Progress

## 2026-12-05

- Created `codex/v1-competitive-phase-5` at `8c1f4f885c1dff77d2b6bacbe949574d2b3a36c5`. The Phase 1 branch head, Phase 2 closure, Phase 3 handoff and COMP-24 implementation, and Phase 4 developer tool commits are ancestors.
- Read the Phase 4 handoff and recorded the Phase 5 starting inventory in the plan.

## Verified local implementation checkpoint

- Current local implementation checkpoint before this documentation commit: `06bc4e26cb98e5d39bf88faa1168d5aab108356f` on `codex/v1-competitive-phase-5`; worktree clean before this documentation update.

- Added additive SQLite foundations for campaigns, finding workflow events, organization notification previews and keyed workspace usage events. No production migration ID was added and no PostgreSQL schema was installed.
- Added exact-SHA and complete-scan evidence checks, bounded CODEOWNERS parsing with last-match precedence, and coordinated finding workflow state with optimistic revisions, assignment, suppression and audit events.
- Hardened workspace audit filters and cursor scoping, authorized invoice-history resolution, and idempotent keyed usage events while preserving explicit test-mode billing gates.
- Focused Vitest: 54 tests passed. Full workspace TypeScript validation, Phase 5 ESLint scope and the web production build passed.
- Added the first authenticated campaign API slice: POST creates an idempotent DRAFT from authorized workspace repositories and exact-SHA complete-scan evidence; GET returns bounded progress and per-finding verification state. It performs no external scan, GitHub write or PR action.
- Campaign contract and regression coverage now pass in the expanded 46-test run.
- Added a tenant-scoped organization notification preview service and authenticated POST route. It records channel decisions only; email, Slack and other external delivery remain disabled.
- Phase 5 foundation regression now includes the notification preview and passes 4/4.
- Added authenticated GET/PATCH finding-workflow routes for history, assignment, lifecycle transitions, comments and evidence-bound suppression. The route requires a server session, workspace finding access, CSRF protection for writes, optimistic versions and existing service authorization.
- Finding workflow contract tests pass 3/3; PostgreSQL execution remains explicitly unavailable until the approved workflow schema/RLS migration exists.
- Added a tenant-scoped organization risk endpoint that aggregates only completed-scan findings and returns explicit coverage (`COMPLETE`, `INCOMPLETE`, `UNAVAILABLE`) plus freshness metadata instead of presenting partial data as a complete posture.
- Added the first measured organization risk surface as a read-only route; its filter/drill-down surface, analytics evidence and security-center summaries are now locally integrated, while external runtime acceptance remains open.
- Added measured organization analytics with bounded UTC periods, scan/finding/migration/PR counts and deterministic CSV export. No latency or completion values are fabricated.
- Added a security-center GET surface backed by the existing redacted, cursor-scoped audit service. It reports only authorized recent evidence and action counts; it does not expose raw secrets or bypass audit capability checks.
- Added campaign lifecycle PATCH transitions with optimistic version checks, idempotency, owner membership validation, bounded retry/cancel behavior, and a completion gate requiring complete post-patch verification. Removed nested SQLite transactions from campaign mutation reads.
- Added dashboard entry points and navigation for measured analytics and the redacted security center, including honest loading/unavailable states and CSV export access.
- Production web build passed after dashboard integration; Next generated 97 static pages and discovered the campaign list/dashboard, organization-risk, workflow, analytics, security and notification-preview routes.
- Campaign creation now validates an optional owner against the same workspace membership boundary before writing coordination records.
- Repository-wide Vitest regression passed: 231 files passed, 3 skipped; 1,753 tests passed, 16 skipped and 19 todo. No regression failures were observed after the Phase 5 dashboard and campaign-scope changes.
- Added a bounded, tenant-authorized campaign list API response and a read-only `/dashboard/campaigns` surface. It exposes persisted coordination state only; execution, GitHub writes, PR creation and external notification delivery remain gated.
- Added a read-only `/dashboard/risk` surface for the existing organization risk endpoint. It preserves explicit COMPLETE/INCOMPLETE/UNAVAILABLE coverage and stale-scan signaling instead of presenting partial evidence as a complete posture.
- Added tenant-authorized GET history for organization notification previews with optional repository filtering and bounded results. Stored decisions are read-only previews; no delivery job or external provider call is created.
- Added the read-only `/dashboard/campaigns/[id]` detail journey, showing exact baseline SHA, repository progress and verification state from the existing authorized campaign endpoint.
- Added bounded security-center action filters and duplicate-parameter rejection through the existing redacted audit boundary. Route regression covers unauthenticated denial, malformed filters and tenant-scoped filtered results.
- Added additive SQLite repository ownership persistence with tenant-scoped GET/PUT API, workspace-settings write authorization, workspace-member validation and bounded owner cardinality. PostgreSQL ownership migration/RLS remains intentionally uninstalled.
- Added a read-only `/dashboard/usage` surface over the existing authorized billing summary. It displays all measured provider-neutral metrics and explicit unavailable/at-limit states without activating billing or changing entitlements.
- Added a read-only organization notification preview panel to `/dashboard/notifications`. It loads bounded preview history, labels all records `No delivery`, and renders channel decisions without invoking delivery or external providers.
- Added a read-only repository ownership panel to repository detail. It reuses the authorized tenant-scoped ownership route, displays manual/CODEOWNERS provenance, and fails closed when the ownership store is unavailable.
- Added a read-only finding workflow panel to finding detail. It consumes the authorized workflow GET route and shows lifecycle, assignment, suppression and bounded event history without adding mutation controls.
- Added redacted security-center filters for action, target type and bounded time windows, plus cursor-based loading of older events. The dashboard remains read-only and uses the existing tenant-scoped audit service.
- Added owner/admin-only repository owner assignment controls using workspace settings role evidence and the existing tenant-scoped PUT route. Member identities are loaded from the authorized workspace member API; no cross-workspace selection is possible.
- Added campaign lifecycle controls for valid start, refresh, retry, complete and cancel transitions. The dashboard sends expected versions and unique idempotency keys; it explicitly labels the controls as coordination-only and does not execute external actions.
- Added bounded UTC period controls to organization analytics and preserves the selected period in the measured CSV export link. Invalid periods remain rejected by the server contract.
- Added a tenant-authorized notification preview form that selects an active workspace repository, event type, subject identifier and severity. It records preview decisions only and clearly reports that no notification was delivered.
- Added an Organization Operations section to the main dashboard linking campaigns, risk, analytics, security, usage and notification preview surfaces. The section is navigation-only and preserves each route's independent authorization and external-action gates.
- Added owner/admin-only finding workflow controls for assignment, lifecycle transitions and suppression. Each write uses the current evidence-bound optimistic version, reason and existing CSRF/capability gates; no external action is triggered.
- Exposed the existing all-or-nothing finding workflow batch primitive through a bounded tenant-authorized PATCH route. Every finding is resolved through repository access before the shared transaction; the batch remains capped at 20 and conflicts roll back the whole operation.
- Campaign detail now links each persisted campaign finding into the existing finding review/workflow surface, preserving the campaign's exact evidence while connecting ownership and resolution review.
- Added tenant-scoped organization notification policy reads and owner/admin writes for channel enablement, severity thresholds, and optional provider/repository filters. Policies only affect preview decisions, emit redacted audit evidence, and never enqueue delivery.
- Included `notification.*` audit actions in the security-center allowlist and added filtered visibility regression coverage, so policy changes are not recorded outside the authorized security view.
- Added the notification policy dashboard panel. Authorized members can inspect effective preview rules; only owner/admin roles can edit channel, severity, provider and repository filters, with explicit preview-only status and no delivery path.
- Added idempotent `migration_generations` and `verification_executions` usage events at the proposal and verification-job transaction boundaries. Stable resource IDs prevent duplicate charging while preserving the existing free-beta and no-live-billing gates.
- Extended the organization risk route with validated severity, status, provider and repository filters, completed-scan evidence aggregation, and a bounded tenant-scoped finding drill-down capped at 100 records.
- Updated `/dashboard/risk` with evidence-aware filters, staleness/coverage messaging, severity summaries and links into the existing authorized finding review surface. It remains read-only and does not create external actions.
- Extended organization analytics with bounded provider scan trends, repository finding trends, measured completed-scan duration, and suppression activity that reports `unavailable` when its optional storage is absent. CSV export includes only these measured fields.
- Added analytics dashboard panels for scan timing, suppression evidence, provider volume and repository findings. Remediation duration remains unreported because the persisted base schema has no trustworthy finding-resolution timestamp.
- Extended the security center with bounded redacted evidence metadata: workspace scope, page completeness, action counts and target-type counts. The API remains read-only and uses the existing audit capability boundary.
- Added an authenticated organization notification digest-preview mode over persisted preview records, bounded to 100 records with event/channel counts and explicit delivery-disabled evidence. It never enqueues or sends notifications.
- Added bounded security-center search over redacted action and target-type fields. Wildcards and unsafe input are rejected, and cursor scopes include the search term to prevent cross-filter pagination.
- Added the authenticated `/api/workspace/operations` overview and dashboard evidence panel, composing tenant-scoped risk, campaign, notification and audit summaries without duplicating mutable state or enabling external actions.
- Added explicit cross-tenant operations denial coverage and fail-closed dashboard payload validation; unrelated users receive 404 and malformed/non-disabled-delivery payloads are not rendered.

COMP-33, COMP-34, COMP-36, COMP-38, COMP-40 and COMP-41 are locally integrated but remain externally unaccepted because independently verified PostgreSQL/staging evidence and portions of the complete customer journey are not complete. COMP-38 now has measured provider/repository, scan-duration and suppression analytics locally integrated, but still requires broader runtime acceptance. COMP-39 now contributes read-only subscription and usage evidence to the operations overview when an existing workspace subscription is present; it does not create a default subscription while reading the overview. COMP-35 now has single and bounded bulk route integration, but still requires broader runtime acceptance; COMP-37 remains locally integrated with external CODEOWNERS and PostgreSQL evidence open. Production remains NO-GO.

Checkpoint `76fa89d396ecead1d15a8c647a4bcd240500f82f` adds measured billing/usage evidence to the tenant-scoped operations overview. Missing subscription storage remains explicitly unavailable, preserving the read-only and no-billing side-effect boundary.

Checkpoint `858c9dbfb200c8ce649cf259b62d781952272659` records the follow-up measured-subscription regression and successful web production build.

The completed hardening validates every usage metric shape (finite nonnegative counts/limits and boolean allowance) before rendering; malformed usage payloads now fail closed.

Final local implementation checkpoint: `c6d5851e` with expanded Phase 5 regression 6 files / 28 tests passing after the parser hardening.

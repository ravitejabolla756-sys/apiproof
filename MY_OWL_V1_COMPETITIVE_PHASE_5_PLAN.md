# MY OWL V1 Competitive Phase 5 Plan

Phase 5 brings provider compatibility evidence into shared workspace workflows. The isolated branch starts at Phase 4 commit `8c1f4f885c1dff77d2b6bacbe949574d2b3a36c5`.

## Baseline inventory

| Task | Baseline | Existing foundation or gap |
| --- | --- | --- |
| COMP-33 Campaigns | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Tenant-authorized campaign creation, exact-SHA evidence, bounded repositories/findings, idempotent lifecycle transitions and review surfaces are implemented locally. Worker execution, PostgreSQL schema/RLS and reviewable PR generation remain gated. |
| COMP-34 Notifications | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Organization preview records, scoped policies, history and bounded digest previews are implemented. Delivery remains explicitly disabled; live email/Slack acceptance is not claimed. |
| COMP-35 Finding workflow | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Assignment, lifecycle, suppression, audit-bound writes and bounded all-or-nothing bulk workflow are implemented locally. PostgreSQL/RLS and runtime acceptance remain open. |
| COMP-36 Organization risk | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Completed-scan evidence, freshness/completeness state, validated filters, bounded finding drill-down and dashboard review are implemented. Authenticated browser and staging acceptance remain open. |
| COMP-37 Ownership | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Tenant-scoped ownership evidence, CODEOWNERS provenance and owner/admin assignment are implemented locally. PostgreSQL/RLS and external CODEOWNERS identity acceptance remain open. |
| COMP-38 Analytics | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Measured date-bounded aggregates, CSV export, scan duration, provider/repository trends and optional suppression evidence are implemented. Resolution duration remains unavailable without a trustworthy persisted timestamp. |
| COMP-39 Metering and entitlements | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Provider-neutral usage events, idempotent migration/verification metering, usage dashboard and existing billing gates are integrated. Paid-provider and hosted entitlement acceptance remain disabled. |
| COMP-40 Security center | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Redacted tenant audit evidence, bounded paging, action/target summaries, exact filters and bounded action/type search are implemented. Browser and hosted PostgreSQL acceptance remain open. |
| COMP-41 Integration | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Main dashboard navigation and the tenant-scoped operations overview integrate shared compatibility, finding, campaign, analytics, security, usage and notification evidence. Complete authenticated browser journey, worker execution and live-provider evidence remain missing. |

External acceptance is BLOCKED_EXTERNAL for the approved PostgreSQL baseline, trusted per-job worker context, sandbox runtime, live GitHub/OAuth, staging and production approval.

## Implementation order

Implement reviewed-change campaigns on the existing workspace and migration boundary. Extend ownership and finding workflow, then wire event previews, risk and remediation analytics. Reuse billing gates and workspace audit persistence. Connect the user journey through authorized routes before the final regression pass.

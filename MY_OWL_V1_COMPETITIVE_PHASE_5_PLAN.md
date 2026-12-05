# MY OWL V1 Competitive Phase 5 Plan

Phase 5 brings provider compatibility evidence into shared workspace workflows. The isolated branch starts at Phase 4 commit `8c1f4f885c1dff77d2b6bacbe949574d2b3a36c5`.

## Baseline inventory

| Task | Baseline | Existing foundation or gap |
| --- | --- | --- |
| COMP-33 Campaigns | NOT_IMPLEMENTED | Existing repository findings, migration plans, verification jobs and resolution evidence are the inputs. There is no campaign lifecycle. |
| COMP-34 Notifications | PARTIAL | Account preferences, an in-app feed, email delivery state and Slack delivery/retry exist. Organization event coverage, digest and preference scope need work. |
| COMP-35 Finding workflow | PARTIAL | Findings, lifecycle events, risk and expiring suppressions exist. Assignment and a coordinated workflow are missing. |
| COMP-36 Organization risk | PARTIAL | Workspace dashboard and compatibility map exist. Organization metrics need evidence and freshness handling. |
| COMP-37 Ownership | NOT_IMPLEMENTED | Workspace membership and repository authorization exist. Repository ownership metadata and authorized assignment are separate concerns. |
| COMP-38 Analytics | PARTIAL | Finding events, post-merge resolution verification and exports exist. Organization aggregates need measured durations, date filters and provenance. |
| COMP-39 Metering and entitlements | PARTIAL | Provider-neutral billing, Dodo webhook verification, free-beta gates, subscriptions, invoices and usage exist. Metering coverage and idempotency need verification. |
| COMP-40 Security center | PARTIAL | Workspace audit events, retention, paging and key redaction exist. Search, broader event coverage and a security overview need work. |
| COMP-41 Integration | NOT_IMPLEMENTED | The developer interfaces share the Phase 4 compatibility engine. The organization workflow and its acceptance evidence are missing. |

External acceptance is BLOCKED_EXTERNAL for the approved PostgreSQL baseline, trusted per-job worker context, sandbox runtime, live GitHub/OAuth, staging and production approval.

## Implementation order

Implement reviewed-change campaigns on the existing workspace and migration boundary. Extend ownership and finding workflow, then wire event previews, risk and remediation analytics. Reuse billing gates and workspace audit persistence. Connect the user journey through authorized routes before the final regression pass.

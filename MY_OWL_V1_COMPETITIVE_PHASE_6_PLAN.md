# MY OWL V1 Competitive Phase 6 Plan

Phase 6 is the final feature-development phase. It starts from Phase 5 commit `a97de8dcca2ca704835de922cffa33d0a4fcb3be` on isolated branch `codex/v1-competitive-phase-6`.

| Task | Status | Evidence boundary |
| --- | --- | --- |
| COMP-42 Enterprise RBAC | LOCAL_IMPLEMENTED | Central role/capability policy, assignment constraints and negative tests are implemented. Hosted PostgreSQL/RLS acceptance remains external. |
| COMP-43 Enterprise authentication/SSO | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Safe OIDC discovery/config, PKCE/state/nonce, claims, verified-domain and explicit-linking contracts are covered by fixtures. No live provider or SAML runtime is enabled. |
| COMP-44 Data governance/privacy | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Private-by-default source handling, explicit external-processing approval, bounded redaction, same-tenant export authorization, disconnect planning and retention/legal-hold decisions are locally tested. Destructive execution and legal policy approval remain disabled. |
| COMP-45 Private runners | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Scoped runner registration, digest/capability validation, exact-source jobs, lease/heartbeat/ack/cancel/revoke/expire transitions and forged-result rejection are locally tested. Runtime registration/execution remains disabled. |
| COMP-46 Operational reliability | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Bounded scheduler readiness, error classification, retry, idempotency and correlation contracts are tested. Hosted scheduler/monitoring evidence remains external. |
| COMP-47 Performance/scalability | LOCAL_IMPLEMENTED / MEASUREMENT_OPEN | Synthetic benchmark contract reports measured latency, throughput, cache rate and resource-limit status. Production capacity targets remain unmeasured. |
| COMP-48 Backup/recovery | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Disposable-only rehearsal plan/evidence gate is implemented. No database was accessed; backup/restore evidence remains required. |
| COMP-49 Six-phase integration | LOCAL_IMPLEMENTED / EXTERNAL_ACCEPTANCE_OPEN | Dashboard, CLI, MCP, VS Code, API, private-runner and export surface contract gate is implemented. Live end-to-end acceptance remains external. |
| COMP-50 Final release acceptance | DOCUMENTED / NO-GO | Inventory, blocker register, staging acceptance plan and release checkpoint are updated from local evidence. |

## COMP-42 permission matrix

`owner` has the complete capability set. `admin` has organization administration and operational capabilities but not workspace deletion or billing. `engineering_manager` can manage engineering analysis, compatibility, migration approval and publication. `developer` can read/write repositories, create campaigns and execute verification. `security_reviewer` can review compatibility, assign/suppress findings and read audit evidence. `billing_admin` can manage billing only. `auditor` is read-only for workspace/repository/audit evidence. Legacy `member` retains its pre-enterprise capabilities.

The server derives the effective role from current workspace membership. Elevated roles can only be granted by an owner; delegated admins can grant developer, legacy member or auditor roles. Revocation remains execution-time membership validation through the existing member-revocation boundary.

## External gates carried forward

PostgreSQL migration/RLS/grants, trusted worker identity, sandbox runtime, staging OAuth/GitHub, hosted CI for the integrated candidate, browser/accessibility acceptance, backup/restore, monitoring, provider/legal/billing approvals and production authorization remain open. Production stays NO-GO.

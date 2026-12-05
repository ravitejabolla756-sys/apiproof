# MY OWL V1 Competitive Phase 5 Test Results

Record focused and integrated runs against the Phase 5 checkpoint here. Phase 4 results remain in that phase's handoff.

PostgreSQL and Docker runtime results require independently verified disposable resources. Browser verification uses synthetic local data.

## 2026-12-05 local evidence

| Check | Result |
| --- | --- |
| Organization/audit, billing and PostgreSQL safety Vitest | PASS — 4 files, 51 tests |
| Phase 5 foundations Vitest | PASS — 1 file, 3 tests |
| `pnpm typecheck` | PASS — all workspace packages and test tsconfig |
| Phase 5 ESLint scope | PASS |
| `pnpm --filter @apiproof/web build` | PASS — Next production build, 88 static pages |
| PostgreSQL 17.2 tenant/RLS/worker integration | NOT RUN — no approved disposable target |
| Browser/security/end-to-end customer journey | NOT RUN — external staging and credentials are not authorized |

| Campaign contract, foundation, organization, billing and PostgreSQL safety regression set | PASS — 5 files, 46 tests |
| Notification preview foundation | PASS — 1 file, 4 tests |
| Notification preview history read path | PASS — covered by the Phase 5 foundation suite (4/4) |
| Campaign and finding-workflow contract tests | PASS — 1 file, 3 tests |
| Organization risk route typecheck/lint | PASS |
| Organization risk route coverage semantics | PASS — typechecked; runtime fixture coverage still pending |
| Organization analytics period/CSV contract | PASS — 1 file, 2 tests |
| Security-center route typecheck/lint | PASS |
| Security-center filter route regression | PASS — 1 file, 3 tests |
| Repository ownership service regression | PASS — 1 file, 3 tests |
| Campaign lifecycle route/service typecheck/lint | PASS |
| Analytics/security dashboard typecheck/lint | PASS |
| `pnpm --filter @apiproof/web build` after dashboard integration | PASS — 98 static pages generated, including `/dashboard/usage`, `/dashboard/campaigns`, `/dashboard/risk`, and the repository ownership API; existing Next ESLint advisory only |
| Complete named Phase 5 test set | PASS — 6 files, 21 tests |

| Campaign list/dashboard regression after final integration | PASS — 4 files, 15 tests |
| Campaign detail route build | PASS — dynamic `/dashboard/campaigns/[id]` route compiled successfully |
| Notification preview dashboard typecheck/lint | PASS |
| Web production build after notification preview dashboard | PASS — 98 static pages generated; existing Next ESLint advisory only |
| Repository ownership dashboard typecheck/lint | PASS |
| Web production build after repository ownership dashboard | PASS — 98 static pages generated; dynamic repository detail route compiled; existing Next ESLint advisory only |
| Finding workflow dashboard typecheck/lint | PASS |
| Web production build after finding workflow dashboard | PASS — 98 static pages generated; dynamic finding detail route compiled; existing Next ESLint advisory only |
| Expanded Phase 5 regression after finding workflow dashboard | PASS — 6 files, 21 tests |
| Security-center filter dashboard typecheck/lint | PASS |
| Web production build after security-center filters | PASS — 98 static pages generated; existing Next ESLint advisory only |
| Expanded Phase 5 regression after security-center filters | PASS — 6 files, 21 tests |
| Ownership assignment dashboard typecheck/lint | PASS |
| Web production build after ownership assignment | PASS — 98 static pages generated; dynamic repository detail route compiled; existing Next ESLint advisory only |
| Expanded Phase 5 regression after ownership assignment | PASS — 6 files, 21 tests |
| Campaign lifecycle dashboard typecheck/lint | PASS |
| Web production build after campaign lifecycle controls | PASS — 98 static pages generated; dynamic campaign detail route compiled; existing Next ESLint advisory only |
| Expanded Phase 5 regression after campaign lifecycle controls | PASS — 6 files, 21 tests |
| Analytics period-filter dashboard typecheck/lint | PASS |
| Web production build after analytics period filters | PASS — 98 static pages generated; existing Next ESLint advisory only |
| Expanded Phase 5 regression after analytics period filters | PASS — 6 files, 21 tests |
| Notification preview form web typecheck/lint | PASS |
| Web production build after notification preview form | PASS — 98 static pages generated; existing Next ESLint advisory only |
| Expanded Phase 5 regression after notification preview form | PASS — 6 files, 21 tests |
| Organization operations dashboard typecheck/lint | PASS |
| Web production build after organization operations integration | PASS — 98 static pages generated; main dashboard compiled; existing Next ESLint advisory only |
| Expanded Phase 5 regression after organization operations integration | PASS — 6 files, 21 tests |
| Finding workflow controls web typecheck/lint | PASS |
| Expanded Phase 5 regression after finding workflow controls | PASS — 6 files, 21 tests |
| Web production build after finding workflow controls | PASS — 98 static pages generated; dynamic finding detail route compiled; existing Next ESLint advisory only |
| Bulk finding workflow route typecheck/lint | PASS |
| Focused campaign/workflow contract tests after bulk route | PASS — 1 file, 4 tests |
| Expanded Phase 5 regression after bulk route | PASS — 6 files, 22 tests |
| Web production build after bulk route | PASS — 99 static pages generated; `/api/findings/workflow` compiled; existing Next ESLint advisory only |
| Campaign-to-finding review navigation typecheck/lint | PASS |
| Expanded Phase 5 regression after campaign-to-finding navigation | PASS — 6 files, 22 tests |
| Web production build after campaign-to-finding navigation | PASS — 99 static pages generated; campaign detail compiled; existing Next ESLint advisory only |
| Notification policy service/API typecheck/lint | PASS |
| Notification policy contract tests | PASS — included in focused suite; 5 tests |
| Expanded Phase 5 regression after notification policies | PASS — 6 files, 23 tests |
| Web production build after notification policies | PASS — 100 static pages generated; `/api/workspace/notifications/policies` compiled; existing Next ESLint advisory only |
| Notification audit visibility typecheck/lint | PASS |
| Security-center notification audit regression | PASS — 1 file, 4 tests |
| Expanded Phase 5 regression after notification audit visibility | PASS — 6 files, 24 tests |
| Notification policy dashboard typecheck/lint | PASS |
| Expanded Phase 5 regression after notification policy dashboard | PASS — 6 files, 24 tests |
| Web production build after notification policy dashboard | PASS — 100 static pages generated; notifications dashboard compiled; existing Next ESLint advisory only |
| Extended usage metering regression | PASS — billing foundation 11 tests; migration/verification targeted suite 62 tests |
| Expanded Phase 5 regression after extended metering | PASS — 6 files, 24 tests |
| Web production build after extended metering | PASS — 100 static pages generated; existing Next ESLint advisory only |
| Risk filter fixture regression | PASS — 5 tests in the Phase 5 foundations file |
| Expanded Phase 5 regression after filtered risk API | PASS — 6 files, 25 tests |
| Risk dashboard typecheck/lint | PASS |
| Web production build after filtered risk dashboard | PASS — 100 static pages generated; `/dashboard/risk` compiled; existing Next ESLint advisory only |
| Analytics measured-metrics regression | PASS — 3 tests; scan duration, provider/repository trends and unavailable suppression evidence covered |
| Expanded Phase 5 regression after analytics metrics | PASS — 6 files, 26 tests |
| Workspace TypeScript after analytics metrics | PASS — all 7 checked packages/apps |
| Analytics dashboard production build | PASS — 100 static pages generated; `/dashboard/analytics` compiled; existing Next ESLint advisory only |
| Security-center evidence-summary regression | PASS — 4 tests; action/target summaries and page completeness remain redacted and tenant-scoped |
| Security-center route/dashboard typecheck and lint | PASS |
| Notification digest preview regression | PASS — foundation suite includes service and authenticated API coverage; 5 tests |
| Notification digest service/route typecheck and lint | PASS |
| Expanded Phase 5 regression after notification digest | PASS — 6 files, 26 tests |
| Web production build after notification digest | PASS — 100 static pages generated; `/api/workspace/notifications/preview` compiled; existing Next ESLint advisory only |
| Security-center bounded search regression | PASS — 5 focused tests, including wildcard rejection and authenticated search |
| Security-center search typecheck and lint | PASS |
| Expanded Phase 5 regression after security search | PASS — 6 files, 27 tests |
| Web production build after security search | PASS — 100 static pages generated; `/dashboard/security` compiled; existing Next ESLint advisory only |
| Organization operations overview regression | PASS — foundation suite includes service and authenticated API coverage; 6 focused tests |
| Expanded Phase 5 regression after operations overview | PASS — 6 files, 28 tests |
| Web production build after operations overview | PASS — 101 static pages generated; `/api/workspace/operations` and the updated dashboard compiled; existing Next ESLint advisory only |
| Operations cross-tenant isolation and parser hardening | PASS — included in the 6-file, 28-test expanded regression; unrelated workspace access returns 404 |
| Web production build after operations hardening | PASS — 101 static pages generated; operations route and dashboard compiled; existing Next ESLint advisory only |
| Usage evidence operations regression | PASS — 6 focused foundation tests; existing subscription absence remains unavailable without a billing mutation |
| Expanded Phase 5 regression after usage evidence | PASS — 6 files, 28 tests |
| Web typecheck with incremental output disabled | PASS |
| Targeted ESLint after usage evidence | PASS |
| Web production build after usage evidence | BLOCKED — existing generated shared-package output files reject writes with EPERM; no application compilation result claimed |
| Measured usage operations regression | PASS — synthetic persisted subscription resolves measured free-plan usage without checkout or provider calls |
| Web production build retry with approved local artifact writes | PASS — 101 static pages generated; operations route and dashboard compiled; existing Next ESLint advisory only |
| Fail-closed usage payload validation | PASS — web typecheck, targeted ESLint and production build after metric-shape hardening |
| Final expanded Phase 5 regression | PASS — 6 files, 28 tests; no failures |

The latest focused Phase 5 run passed 28 tests across 6 files. External PostgreSQL, browser and live-provider checks were not claimed as local passes. The first build attempt was blocked by sandbox artifact permissions; the approved local retry completed successfully with 101 generated pages.

## Repository-wide regression evidence

| Check | Result |
| --- | --- |
| `pnpm exec vitest run --reporter=dot` | PASS — 231 test files passed, 3 skipped |
| Repository-wide Vitest tests | PASS — 1,753 passed, 16 skipped, 19 todo (1,788 total) |
| Duration | 1,026.76 seconds |

The repository-wide run completed without failures. The skipped and todo tests remain explicit evidence gaps rather than passing acceptance claims; PostgreSQL, browser, staging and live-provider verification remain external gates.

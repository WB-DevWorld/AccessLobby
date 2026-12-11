# Implementation status

File linked from [README.md](README.md). Updated 11 December 2026. Compare this checkpoint with Git, CI, and a fresh public health read before acting. **Completed** means the named source scope exists and has the evidence cited. It does not mean the installed environment accepted it.

## Next action

Confirm PR 139 and PR 140 are still the open heads, then do not mix their work. The first unresolved engineering gate on this checkout is the failed image audit on [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139). A package fix belongs on its own branch from current `main`, using [infra/keycloak/runtime/README.md](../../infra/keycloak/runtime/README.md). Do not dispatch `qualify_private` and do not deploy. Full order: [NEXT_STEPS.md](NEXT_STEPS.md).

## Checkpoint

| Item | Value |
| --- | --- |
| Audit date | 11 December 2026 |
| Branch | `feat/private-staging-qualification` |
| HEAD | `135b6920e214aeb810758e6c24902f2a8c318036` |
| `origin/main` | `850c95a1921ee88c6fe3f2d987130033a4fb1626` |
| Public API `/health/live` and `/health/ready` | VERIFIED HTTP 200, version `850c95a1921ee88c6fe3f2d987130033a4fb1626` |
| Public web home | VERIFIED HTTP 200. Body was not used as a source pin. |
| This audit's test run | Not run. No `pnpm test`, Python suite, PHP suite, Docker build, or browser pass was executed for this package. |
| Production | **NO_GO** |

## What this commit adds

VERIFIED from `git show --stat 135b692`. Five files, documentation and operations only:

- `.github/workflows/promote-staging.yml` — input `qualify_private`, job `qualify-private`.
- `infra/operations/promote_staging.py`
- `infra/operations/test_promote_staging.py`
- `infra/operations/test_private_qualification_workflow.py`
- `docs/runbooks/staging-delivery-workflow.md`

Application runtime, Dockerfiles, dependencies, schema, and WordPress bytes are unchanged by that commit. PR 139's own test plan says the operations unit tests passed on Linux (ATTRIBUTED in the PR body). Hosted `verify` failed afterward. Local Python tests were not re-run in this audit.

## Source capabilities

| Capability | Source state | Evidence in this checkout | Remaining acceptance |
| --- | --- | --- | --- |
| Durable person and OIDC API | Implemented | `apps/api/src/identity.ts`, `apps/api/src/auth.ts`, `apps/api/migrations/001_identity.sql`, `apps/api/test/identity.integration.test.ts`, `apps/api/test/auth.test.ts` | Issues [5](https://github.com/WB-DevWorld/AccessLobby/issues/5) and [6](https://github.com/WB-DevWorld/AccessLobby/issues/6) are open. Installed login on the current public SHA was not exercised here. |
| Session revocation and backchannel logout | Implemented | `apps/api/migrations/002_session_revocation.sql`, `apps/api/src/logout.ts`, `apps/web/app/auth/logout/route.ts`, `apps/web/lib/shared-logout.ts` | Participating-peer propagation and installed logout matrices are not closed by the source. |
| Organizations, invitations, contexts | Implemented | `apps/api/src/organizations.ts`, `apps/api/src/organization-workspace.ts`, `apps/web/app/contexts/page.tsx`, `apps/web/app/organizations/` | Issue [25](https://github.com/WB-DevWorld/AccessLobby/issues/25) remains open. Exercise the revision that is actually installed. |
| Application registry, origin proof, grants, entry | Implemented | `apps/api/src/applications.ts`, `apps/api/src/application-grants.ts`, `apps/api/src/origin-proof.ts`, `apps/web/app/apps/` | Issue [44](https://github.com/WB-DevWorld/AccessLobby/issues/44) is open. DNS proof and private activation are not implied by the UI. |
| Peer-session receipts | Implemented | `apps/api/migrations/005_peer_session_receipts.sql`, `apps/api/src/peer-sessions.ts`, `apps/web/lib/session-receipt.ts` | Only clients that negotiate receipts are covered. Grace is not remote logout. |
| WordPress platform column and plugin | Implemented as a pilot | `apps/api/migrations/006_wordpress_platform.sql`, `integrations/wordpress/` at `0.1.0-alpha.9` | Issue [59](https://github.com/WB-DevWorld/AccessLobby/issues/59) is open. Draft PR [60](https://github.com/WB-DevWorld/AccessLobby/pull/60) is historical. Do not merge it to "finish" the plugin. Estate qualification notes say email-collision refusal and a truly new registration from WordPress were NOT RUN. |
| Operator console | Implemented in source; earlier staging render accepted inside its own date | `apps/web/app/admin/`, `apps/api/src/operators.ts`, `apps/api/migrations/009_platform_operators.sql`, ADR 015 | Issues [72](https://github.com/WB-DevWorld/AccessLobby/issues/72), [74](https://github.com/WB-DevWorld/AccessLobby/issues/74), [76](https://github.com/WB-DevWorld/AccessLobby/issues/76), [85](https://github.com/WB-DevWorld/AccessLobby/issues/85), [90](https://github.com/WB-DevWorld/AccessLobby/issues/90) are open. |
| Person suspend/resume and authentication cutoff | Implemented | `apps/api/src/person-controls.ts`, migration `011` | Installed human journey not run in this audit. |
| Activation jobs | Implemented in API and worker source | `apps/api/src/activation-jobs.ts`, `apps/api/src/activation-worker.ts`, migration `013` | One recorded consumer activation succeeded at attempt 1. That does not install the worker for every environment and does not grant person entry. |
| Suspension, session inspection, launch metadata, audit export, own-session history | Implemented | Migrations `014`–`017` and the matching `apps/api/src/*` stores. Web pages exist under `apps/web/app/admin/` and `apps/web/app/security/`. | Issue 85 tracks live qualification of the round-4 slice. Later rounds added source fixes. They do not inherit older image acceptance. |
| Reference consumer | Implemented as a demonstration | `examples/reference-consumer/README.md`, 25 files under `examples/reference-consumer/test/` | Issue [12](https://github.com/WB-DevWorld/AccessLobby/issues/12) is open. Historical callback 502 cause is UNKNOWN. Do not requeue activation. |
| PWA | Implemented in web source. Desktop installed acceptance is a dated owner result. | `apps/web/app/manifest.ts`, `apps/web/lib/pwa-worker.ts`, [docs/standards/PWA.md](../standards/PWA.md), [docs/qa/pwa-2026-09-30/build-b-acceptance.md](../qa/pwa-2026-09-30/build-b-acceptance.md) | Issue [52](https://github.com/WB-DevWorld/AccessLobby/issues/52) is open for mobile and remaining edge cases. Issue 48 was not in the open-issue list on 11 December 2026. This audit did not re-read the closed issue. |
| Owned IAM 26.8.2 derivative | Source pins and build scaffolding exist | `infra/keycloak/source-build/pins.json`, `infra/keycloak/Dockerfile` | Not the engine the 5 December checkpoint says is installed (`26.7.4`). Image audit on PR 139 failed. Do not switch the live engine from this package. |
| Staging qualification job | Implemented on this branch only | Workflow and `infra/operations/promote_staging.py` | Not on `main`. CI verify failed. Private dispatch not performed. |
| Shared project memory (PR 140) | Unmerged on another branch | Not in this working tree except by the overlap this package now creates | Reconcile. Its image audit also failed. |
| POII, DonLoft, production | Not implemented as adoption or promotion | Issues 8, 9, and 10 | Pending. |

## Tests present, not re-run

| Suite | Location | How the repo says to run it |
| --- | --- | --- |
| API | 55 `apps/api/test/*.test.ts` files plus extra `.mjs` smokes | `pnpm --filter @accesslobby/api test` |
| Web | 57 `apps/web/test/*.test.ts` files | `pnpm --filter @accesslobby/web test` |
| Reference consumer | 25 files under `examples/reference-consumer/test/` | `pnpm --filter @accesslobby/reference-consumer test` |
| Operations and scripts | `infra/operations/test_*.py`, `infra/scripts/test_*.py` | `python3 -m unittest discover` as in [CONTRIBUTING.md](../../CONTRIBUTING.md) |
| Keycloak source and runtime | `infra/keycloak/source-build/test_*.py`, `infra/keycloak/runtime/test_*.py` | CI fast-checks. `python3 infra/keycloak/runtime/verify_lock.py` |
| Private IAM | `infra/private-iam/` | CI fast-checks |
| WordPress | `integrations/wordpress/tests/` | `composer test` and `composer analyze` from that directory. Local PHP was historically NOT RUN on some rounds. |
| Joined browser and PostgreSQL | CI job `verify` | Not a substitute for a laptop run, and not a substitute for a live journey |

Historical pass counts in [CURRENT-WORK.md](../../CURRENT-WORK.md) belong to the commit named in that paragraph. Do not cite "282 API tests passed" as the result for `135b692`.

## Twelve workstreams

The readiness mission kept twelve packages. The latest map in this checkout is [docs/production-readiness/round22-major-workflows.md](../production-readiness/round22-major-workflows.md). Round 23 in [CURRENT-WORK.md](../../CURRENT-WORK.md) says those twelve continue and that a provider-diagnostic correction still needs qualification. None of the twelve is a production acceptance.

| # | Package | What is still open in that map |
| --- | --- | --- |
| 1 | Operator custody | Private lane still required. |
| 2 | Runtime baseline | Installed source and private inventory are not inferred from a public page. |
| 3 | Compatible selection | New bytes need their own image qualification. |
| 4 | Consumer | Callback 502 cause UNKNOWN. Do not requeue the successful activation. |
| 5 | Account and native authentication | Human custody, mailbox, and forms still required for recovery claims. |
| 6 | Sessions and history | Fresh installed receipt journeys are separate from source fixes. |
| 7 | Organizations and operator actions | Installed person, session, app, and organization actions remain open. |
| 8 | WordPress | Estate rollout and emergency recovery gates remain open. |
| 9 | Human IAM | `26.7.4` recovery is distinct from the `26.8.2` privileged helper. |
| 10 | Provider and recovery | No accepted current-provider restore in the round-23 note. |
| 11 | Monitoring | Owner arrival was acknowledged. Do not send another test. Full coverage is open. |
| 12 | Devices | Android and iOS installed journeys NOT RUN. |

## Mission clock

[docs/production-readiness/README.md](../production-readiness/README.md) defines 72 shared active hours on a union clock. PR 140 says a 5 December evidence checkpoint had time remaining **then**, and that the current remainder is UNKNOWN until the coordinator reconciles later intervals. This audit did not open `task-ledger.json` on `evidence/production-readiness-20261129` and does not state a remaining balance. Do not invent one.

## Session checkpoint

**11 December 2026 · Handoff audit · working tree on `feat/private-staging-qualification`.** Inspected governing docs, API and web layout, migrations, Compose, workflows, plugin README, git status, open issues, PR 139, PR 140, and public health. Wrote `docs/cursor-handoff/` and pointed `AGENTS.md`, `CURRENT-WORK.md`, and `WORKSPACE-GUIDE.md` at it. Did not change application code, run the test matrix, or touch a host. Next agent: follow [NEXT_STEPS.md](NEXT_STEPS.md). Production remains **NO_GO**.

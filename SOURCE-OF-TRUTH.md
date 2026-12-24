# Source of truth

Use [AGENTS.md](AGENTS.md) and [project memory](docs/handoff/README.md) to resume work. This file records authority and dated owner decisions. Check [current status](docs/handoff/STATUS.md) and the pull requests it names for later implementation and release evidence.

Current owner instructions govern intent. Sanitized decisions here reflect focused acceptance of the 2026-09-23 AccessLobby Source Pack (DEC-001 through DEC-011, conflict/traceability registers), its attached August 7 and August 30 evidence, the transfer-kit D-008/D-009, and native AccessLobby 1/2 verification on 2026-09-24. The raw pack and documents are private working evidence and are deliberately absent from Git.

The September 29 [current-state audit](docs/ACCESSLOBBY-CURRENT-STATE-AUDIT.md) and [MVP reconciliation](docs/ACCESSLOBBY-MVP-RECONCILIATION.md) incorporate later controlled-pilot/generic-consumer corrections, the account and first-party onboarding implementation, exact-revision operator evidence and native-document checks. They preserve historical expectations and unresolved ownership rather than silently redefining product intent.

Summaries of the earlier working papers are in [origins and early choices](docs/handoff/PROJECT_ORIGINS.md).

Runtime truth comes from committed SHA, CI, migration state and observed deployment. Historical suggestions do not prove implementation. A disagreement is recorded as SOURCE EXPECTATION / LIVE FACT / CONFLICT / RESOLUTION before altering product truth.

## Accepted own-authentication policy — 29 November 2026

AccessLobby accounts authenticate through AccessLobby's own identity service.
External upstream identity providers, including hidden, disabled or link-only
broker configurations, are excluded. Earlier optional social-provider and
implicit enterprise-federation suggestions are superseded. This does not
change the accepted WordPress migration modes or authorize removing existing
identity data. [ADR021](docs/adr/021-own-authentication-policy.md) records the
reconciliation guard and its limits. On 22 December 2026 the owner allowed one
exception, for the staff of companies the owner approves one by one
([SSO-001](docs/handoff/decisions/SSO-001.md)); it is off until a company is
approved. The default cross-ecosystem SSO direction
remains accepted product intent; it does not prove a global realm topology has
been implemented.

## Current PWA decision — 2026-09-30

The owner explicitly decided that AccessLobby **is a Progressive Web App**. Installability, safe service-worker updates, an offline/degraded shell and installed-device acceptance are required product work. An offline shell never authenticates or authorizes a person, and no browser cache becomes identity, membership or application-access truth. The current implementation standard is [docs/standards/PWA.md](docs/standards/PWA.md); issue #48 tracks exact-artifact staging and device qualification. Older “PWA where appropriate” language is historical, not current intent.

The [September 30 desktop staging acceptance](docs/qa/pwa-2026-09-30/build-b-acceptance.md) records the owner's physical installed sign-in/logout, truthful offline/reconnect and real A→B session/theme preservation with exact running web digests. Mobile and additional installed edge cases remain NOT RUN under [#52](https://github.com/WB-DevWorld/AccessLobby/issues/52); the desktop result does not establish production or all-platform acceptance.

## Operator staging deployment — updated 2026-11-28

Committed evidence0d81d1f accepted the original operator deployment, isolated restore and migrations001–006/009–015. Later8aa3db2/3c7834b established the real human’s three operator grants. Evidence d8ebd66a95d18903f3ff8caae405a4db6233b79c now establishes rendering release713140ad93ba1ade406ec6af4cfffb052a817a9c at its exact API/web digests, matching durable/effective pins and activated worker. Evidence65bedeb65b945f456229a7d79aaab6c5b09b6bab accepts visible owner overview/all3capabilities, hard reload, People→Overview, all4directory/history tables, nested organization and closed realm disclosure at11:21:16–11:21:52UTC on28November. No assets failed, migration ran or role was regranted. This supersedes the hidden/signed-out visible-read gate, without establishing the exact original Edge cause. [Current evidence](docs/qa/operator-staging-2026-11-27/README.md), [release pins](docs/releases/operator-rendering-copy-staging-2026-11-27.json).

Private Keycloak browser access, controlled administrative mutation/session/app-lifecycle qualification and production remain separate gates. New round-four source work adds self-service recorded sessions, safe app launch metadata and audit tooling; it is not accepted on staging merely because the prior console passed. Preserve accepted WordPress users/mappings/roles/orders; totals are dated observations rather than targets.


## Five-feature source release — 2026-11-28

PR86 source8f63578deb485a9457522f2b8ff0d4b89bb2c588 delivers ordinary recorded sessions/history, owner grant expiry/listing, admitted app launch links and audit filtering/CSV. Its tree matches the qualified head; all15head checks, main CI/WordPress/theme and source-bound publication pass. [Release pins](docs/releases/operator-round4-staging-2026-11-28.json) select only API/web and additive016/017 migrations. The latest [owner-forwarded operator report](docs/qa/operator-round4-staging-2026-11-28/README.md) reports that release running, matching live/ready source, migrations001–006/009–017, anonymous admin401, activated worker and a matching isolated PostgreSQL17.11 restore. No new operator evidence commit or timestamp was supplied, and this integrator did not independently inspect the deployment. All five feature acceptance gates remain NOT RUN; rollout is distinct from acceptance.

The inactive fixture request/edit/cancel/resubmit is reported complete and remains requested. TXT/A publication, public proof, independent review, private activation and the new consumer remain pending. A separate ordinary status fixture completed genuine Code+PKCE, taking active people14→15; suspension/resumption remains NOT RUN. Existing five active applications, three owner grants, IAM/gateway, SMTP and WordPress remain unchanged; the new application total was not reported. Default certificate-source protection correctly refused an unsafe ancestor. The explicit pinned-manager source mode is a source follow-up, not evidence of live materialization, private-console access or a new app release. Issues59/72/74/76/85 stay open.

Committed operator evidence20595397a8c9e0bd97462d36ba7ed3aed76acbf4 supersedes that DNS-pending observation: public TXT/A, API-container TXT and product proof pass for the same request; stale edit is refused without mutation. Independent review/activation/new consumer and actual feature gates remain open. The3d0f9ca helper's actual manager source refused manager_mount_changed with store unchanged; its cause and private-console route remain unaccepted. Round-five ten-feature source work underIssue90 runs independently; it changes no selected live artifact or owner grant. Its tested candidate is not a production or live acceptance claim.

## Active readiness mission — 2026-11-28

PR91 is merged as3ac2df7 with its qualified exact tree/CI/publication. Its ten source packages remain accepted within their scope; applicable new live journeys are not inferred. Latest remote qualification20595397 accepts public/product DNS proof on the same requested fixture. Fresh public live/ready at20:55UTC still return8f63578. These observations supersede the earlier round-five moving-candidate/DNS-pending descriptions.

The owner authorized72 shared active project hours and directed finalization using the existing ChatGPT/Cursor setup. The coordinator's [canonical mission ledger](docs/production-readiness/README.md) preserves all60 definitions, union-time accounting, concurrent work and accepted evidence. A separate production target is not invented or requested again; production-ready and production-promoted remain false.

The successor candidate fixes actual private-response/transaction authentication, receipt/grant expiry, protocol, DB failure and migration issues and supplies native recovery/privileged verification, request budgets, backup/monitoring/rollback tools and concise operator instructions. [Current evidence and boundaries](docs/qa/production-readiness-2026-11-28/README.md) distinguish local component proof, exact-source CI, images, real IAM, host and human acceptance. The3ac2 promotion prompt is superseded while this exact successor qualifies. Cursor retains sole serialized live changes and the preserved qualification branch. No owner grants, IAM/SMTP/token policy, DNS or WordPress data/settings were changed by this coordinator.


## Existing-environment mission candidate checkpoint — 28 November 2026

The owner directs finishing the existing AccessLobby/Cursor setup. PR92 source26e8c6cb/tree9b1f1025 was tested at equal-tree mergeb1c90ffb in CI46208620763. Functional/native/recovery and actual API packaging checks pass; a new baked inventory unit fails before three-image/scanner execution. Its original stderr is missing and exact cause unknown. A reviewed owned-filesystem correction passes14focused tests; actual successor images still require qualification. Source8 genuine HIGH/CRITICAL findings remain on record. Main3ac2df7 and qualification20595397 remain preserved; no root live change or production claim is made. [Canonical mission and evidence](docs/production-readiness/README.md) retain exact boundaries.

# Task dependencies and acceptance

[Shared memory](README.md) · [Current status](STATUS.md) · [Decisions](DECISIONS_LOG.md)

Use [the current next action](STATUS.md#next-action) to set priority.

## Recommendations

Advice from the [retrospective](PROJECT_RETROSPECTIVE.md), 23 December 2026, in the order we would do it. It is not approval: the owner decides on production, spending, legal text and contact with outside companies ([GOV-001](DECISIONS_LOG.md#gov-001)).

| # | Recommendation | Gain | Needs |
| --- | --- | --- | --- |
| 1 | Finish the staging checks and bring production up to date | People receive two weeks of fixes and features | Test accounts, the owner's yes |
| 2 | Create one ordinary person, one owner and one operator per environment | Unblocks acceptance, alerts on the sign-in journey, and issue 237 | The owner, once |
| 3 | Pause new features until what exists has been tried | Smaller risk and less upkeep | Agreement on a limit |
| 4 | Release to production weekly, security updates sooner | Small, reversible steps | A fixed slot |
| 5 | Split the shared lists by feature (`main.ts` is split, [CTL-001](decisions/CTL-001.md)) | Parallel work without conflicts | A quiet slot after the shops' opening |
| 6 | Watch five people use it, on their own phones and with a screen reader | Evidence we do not have | Participants |
| 7 | Move production to three servers, with a restore test and a rehearsed way back | Sign-in survives the loss of one server | The owner's yes and the remaining orders |
| 8 | Give connected apps a small test set for the contract | Contract changes are noticed at once | Agreement with the app teams |
| 9 | Give each switched-off feature a trial date or remove it | Less code to look after | Product decisions |
| 10 | Tidy the old issues, and reorder the integration contract around what an app must do | New people start from the truth | One documentation task |
| 11 | Choose how much data loss and downtime is acceptable, and add alerts for missing backups | Backups match a real need | The owner's numbers |
| 12 | Fill in OWASP ASVS level 1 with evidence, then ask for an outside security test | Weak points found by us first | Time, then a budget |

## Work the commerce teams asked for

Asked on 24 December 2026 in the shared records [0025](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/adr/0025-who-sells-and-who-buys.md), [0038](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/adr/0038-acting-for-a-business.md), [0039](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/adr/0039-a-restore-is-an-event.md) and [0041](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/adr/0041-search-engines-and-ai-buyers.md), which are proposed and not approved by the owner. AccessLobby's side is [COM-001](decisions/COM-001.md). Builder: the work stream "Build foundations for the unbuilt products". **CO4 is done; CO1 to CO3 are not started and no date is promised.** They wait for the opening on 28 December, the twenty trial products and the owner's yes.

| ID | Work | There today | Done when | Still open |
| --- | --- | --- | --- | --- |
| CO1 | Four rights: see business prices, order, change prices, stop a product | The catalogue of six rights ([ASSIGN-001](decisions/ASSIGN-001.md)) and the check ([ACCESS-001](decisions/ACCESS-001.md)). Every right already has an end date, at most 400 days | One app asks for one action on staging, and a removed person is refused | Which app is first. Whether a *buying* business must first connect each shop, as the check demands today. AI agents: their limits name no business ([MID-004](decisions/MID-004.md)) |
| CO2 | A list of removed people, ended rights and deleted accounts that survives a restore | Built in source: the restore record ([RST-003](decisions/RST-003.md)). It is made from the damaged database at the moment of the restore, so nothing is kept between restores | In a rehearsal with an older backup, nobody who was removed gets in after the list is applied and before the doors open: passed on test databases. Left: the same on a real server | If no copy of the damaged database can be read there is no list. Whether to keep a second copy elsewhere, for how long, and what the law lets us keep |
| CO3 | A business that merges keeps its old ID | IDs do not change with the name, and no code deletes an organization. There is no way to record a merger | An app that asks with the old ID learns the new one, and no right moves by itself | Who confirms a merger (the owner has not decided who checks businesses) |
| CO4 | A test of the access check with a database that hangs | `organization-access-hanging.integration.test.ts` runs with the others: every caller is refused within 11 seconds and the next check works again ([ACCESS-001](decisions/ACCESS-001.md)) | Done, 24 December 2026 | Nothing |

## Task dependencies from 11 December

These identifiers preserve the work breakdown from [PR 141](https://github.com/WB-DevWorld/AccessLobby/pull/141). They are separate from mission ledger IDs. A dependency describes needed evidence and confers no operational permission.

| ID | Work and dependency | Evidence to collect and when to stop |
| --- | --- | --- |
| D0 | Follow [SESSION START](README.md#session-start). Identify the Git root, local edits, fetched main, active PRs, tested merge commits and separately observed runtime. | Resolve differing claims by date and scope. Mark inaccessible state unknown. Do not assume the checkout is deployed. |
| D1 | **Accepted at `d0a1de9`.** On later changes check [H-003](DECISIONS_LOG.md#h-003) against the accepted main tree. | Require one entry point, three mandatory files, six supplemental guides and passing clean-checkout tests. Keep the historical proposal as a reference. |
| E1 | **Accepted at `974299c` for source and PR checks.** Check [PR 142](https://github.com/WB-DevWorld/AccessLobby/pull/142) and the [signed runtime procedure](../../infra/keycloak/runtime/README.md) before starting another fix. | Verify the inventory, runtime tests and a clean five-image audit at the exact tested source. Repeat the relevant CI after changing the base. |
| E2 | **Accepted at `6511f94` for source and PR checks.** On later changes verify [the private qualification corrections](ISSUES_AND_KNOWN_LIMITATIONS.md#private-qualification-review) on the selected revision. | Require negative fixtures, non-mutating workflow isolation, review and passing hosted checks on the actual combination. |
| E3 | Only after E2 is accepted on main and separate operator authorization exists, verify enrollment and qualification with promotion off. | Compare the sanitized source IDs and result categories with the protected installation and publisher records. Inspect digests only in the protected context. Stop at any mismatch. |
| A1 | Protected operator identifies the actual release under current authorization. | Preserve previous checkpoints and record source, image digests, migration versions and checksums, engine and workers. Public health cannot supply these. |
| A2 | Using A1, inspect issues 6, 25, 44 and [237](https://github.com/WB-DevWorld/AccessLobby/issues/237) (which replaced 72, 74, 76, 85 and 90 on 21 December 2026) against installed journeys. | Include denial and recovery. Separate partial evidence from acceptance. Stay within approved account, mail and grant scope. |
| A3 | Using A1, verify the fixture owner's entry grant and isolate the consumer 502. | Trace callback, local link, denial, receipts and logout. If blocked, preserve only a sanitized failure category. Never repeat activation. |
| A4 | Using A1 and a backed-up training target, reconcile issue 59 with [R3.08](https://github.com/WB-DevWorld/AccessLobby/blob/be5140f82c9ac96b6b8400bbad9975f75daa7017/docs/production-readiness/task-ledger.json). | Preserve accepted collision and registration results. Verify compatibility and emergency access. Keep hybrid settings, mappings and orders intact. |
| A5 | On a known installed digest, follow the [PWA standard](../standards/PWA.md) and issue 52. | Record Android and iOS results separately. Desktop success cannot establish mobile acceptance. |
| O1 | Rehearse [recovery](../runbooks/recovery.md) in an isolated stack with a matching issuer. | Time both database restores, login, upgrade and rollback. Stop if live credentials or services would be required. |
| O2 | Compare provider and writer evidence under [the inspection runbook](../runbooks/offhost-object-inspection.md). | Prove off-host integrity, privacy and isolated restore. No live bucket writes or duplicate monitoring test. |
| P1 | Reassess issue 10 after release-specific operational, consumer and applicable journey gates. | A written decision must cite evidence and outstanding gaps. Keep production NO_GO while required proof is missing. |

Track POII and DonLoft adoption independently in issues 8 and 9. Keep peer implementation outside this repository.

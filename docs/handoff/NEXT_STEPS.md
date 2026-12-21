# Task dependencies and acceptance

[Shared memory](README.md) · [Current evidence](IMPLEMENTATION_STATUS.md) · [Decisions](DECISIONS_LOG.md)

Use [the current next action](IMPLEMENTATION_STATUS.md#next-action) to set priority. These identifiers preserve the work breakdown from [PR 141](https://github.com/WB-DevWorld/AccessLobby/pull/141). They are separate from mission ledger IDs. A dependency describes needed evidence and confers no operational permission.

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

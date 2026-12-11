# AccessLobby active production-readiness mission

Begin with [AGENTS.md](../../AGENTS.md) and the [shared project memory](../handoff/README.md). Record the result in the [living tracker](../handoff/IMPLEMENTATION_STATUS.md) at handover. The [canonical evidence branch](https://github.com/WB-DevWorld/AccessLobby/tree/evidence/production-readiness-20261129/docs/production-readiness) owns the active clock and task ledger. Reconcile its latest dated files with protected returns. The local ledger, selections and batches on main below are historical. Do not use their totals as a current balance or replay an old batch.

See the [release checkpoint and pause/resume guide](../runbooks/release-checkpoint.md) for published evidence, supported staging scope and handover.

Owner authorization: 28 November 2026. Continue the existing deployment and Cursor route. The owner subsequently directed the coordinator to finalize what is available now; a separate production target is not a prerequisite for this work and is not represented as accepted.

The allowance is **72 shared active project hours**, measured as the union of authorized worker intervals. Parallel work counts once. Earlier project history, inactivity, user waits and wholly unattended CI/test waiting are excluded. The coordinator owns the clock; workers return observed UTC intervals rather than separate competing project totals. Unknown intervals are not invented.

- [Historical clock and raw worker intervals](active-work.json)
- [Sixty-package evidence/task ledger](task-ledger.json)
- [Original requirements and owner-extension matrix](requirements-matrix.md)
- [Original independent Cursor batch](cursor-batch-01.md)
- [Historical second acceptance batch](cursor-batch-02.md) — successor source/digests remain unselected until exact qualification
- [Previously qualified artifact selection](../releases/production-readiness-selected-2026-11-28.json)

Open intervals count only through their last recorded observed boundary. The ledger does not accrue background time while the session is stopped. Save a closed checkpoint before yielding, with exact source, worktrees, findings, next commands and remaining allowance. A later session resumes this mission and ledger.

## Baseline and first allocation

Main and merged PR91 source are `3ac2df7db0131b7f5c9fedce7b6b574d5b1f3891`, tree `99f520abb5a344bae97dec365af299468656adc3`. All ten R1 source packages retain their existing review, tests, CI and source-bound publication evidence. They are not rebuilt for the task count. Their affected staging journeys remain separately unaccepted.

The latest remote Cursor evidence remains `20595397a8c9e0bd97462d36ba7ed3aed76acbf4`: selected staging source `8f63578`, proof-verified requested fixture and preserved WordPress state. A fresh direct HTTPS observation at20:55UTC returned live/ready200 and the same8f63578 source. It proves health/source only; no newer feature or deployment acceptance is inferred. Existing worktrees and qualification branch are preserved.

| Package | Owner | Ready work |
|---|---|---|
| R2.01 | Human/recovery agent | Registration/verification continuation and truthful native recovery entry |
| R2.02 | Human/recovery agent; Cursor delivery | Reset/recovery implementation and genuine delivered-flow qualification |
| R2.03 | Identity/authority agent | Durable mapping across concurrency, restart and contact changes |
| R2.05 | Identity/authority agent; coordinator review | Current actor enforcement through queued administrative actions |
| R2.08 | Organization agent | Current actor enforcement and complete native organization/invitation actions |
| R2.09 | Cursor | Qualified metadata diagnosis and supported private IAM browser route |
| R3.09 | Receipt/failure agent | Actual HTTP/browser outage deadlines, scope and recovery |
| R5.03 | Migration/rollback agent | Concurrent migration protection and actual old-binary/schema rehearsal |
| R5.04 | Operations agent; Cursor installation | Executable protected scheduled off-host backups and integrity/failure evidence |
| R5.08 | Operations agent; Cursor response | Executable monitoring and an exercised approved response route |

Six new isolated branches/worktrees start at the reconciled main. Coordinator owns shared routes, contracts, ledgers, integration, release selection and independent review. Cursor is the only protected live mutation operator. R2.10/R4.07/R5.07 receive related evidence from this allocation rather than competing implementations.

## Original release hold

The combined candidate fixes administrative, owner, organization and receipt completion checks, first-login/database deadlines, protocol validation and concurrent migration delivery. Local functional results are recorded in the candidate evidence. Native engine, exact-source CI, image audit and actual host acceptance remain distinct gates. Do not promote the previously published pair as a final production-ready release while these findings remain unresolved. Independent private-IAM diagnosis, recovery and read-only operations inspection can continue.

Code-ready, CI-qualified, staging-accepted, operations-ready, production-ready, production-promoted and pilot-accepted remain separate evidence fields. Merges, published images, empty pages and health checks cannot fill missing fields.

## Integrated candidate

See [the current implementation/evidence](../qa/production-readiness-2026-11-28/README.md), [daily operator instructions](../runbooks/accesslobby-operator-daily-guide.md), [request budgets](../runbooks/request-budgets.md), [privileged verification/recovery](../runbooks/privileged-mfa.md), and [backup/monitoring operations](../runbooks/production-operations.md). Public promotion instructions for3ac2df7 were marked superseded; Cursor should use only the current bounded batch.

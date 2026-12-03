# Round17 owner and operator transaction authority

Relates to #10, #74, #76, #85 and #90. Baseline application source:
`b3e6ac1b03f130a8701e689464a87805925e5ffd`. The shared client-lock helper is
coordinator commit `47c29e0`, preserved without modification in this lane.

## Major areas and actual corrections

| Area | Observed defect | Correction and evidence |
|---|---|---|
| Owner applications, lifecycle, portfolio/progress and grants | An owner authenticated through a stored suspended account client could still create an application and use private owner operations after the earlier HTTP preflight. | Lock the verified calling client before target application/person locks in each owner transaction; keep current owner/provider/session and completion checks. A native baseline regression fails before correction; final controls refuse seven mutations and six private projections without changing domain records. |
| Operator controls and private directories | Current operator roles and browser identity did not recheck or fence the stored authenticating client. A suspended first-party web client still completed a person-status change and returned private reads. | Lock the calling client before target application/person/role locks across seven browser mutation paths, common reads, the operator-grant directory and person relationships. Original two native regression groups fail; real client-row waits and reverse audit waits prove the resulting serialized order. |
| Owner grant expiry presentation | A grant deadline passed during the final awaited authentication reply, but the list retained the earlier SQL `expired:false` projection. | Derive displayed expiry from the stored deadline after final authentication and commit. Recorded active/revoked status is unchanged. A real positive finite grant followed by a PostgreSQL-delayed final auth reply fails before correction and passes afterward; application entry independently denies the expired grant. |

Stored registry state takes precedence over the already-verified legacy
allowlist. Missing registry rows retain that compatibility. Protected internal
calls without HTTP authentication retain their explicit database authority.
The calling-client lock is acquired before domain locks and held through commit;
role/owner/review-generation, proof, snapshot, cutoff, expiry and session-ending
checks remain in place. No client, user, app grant, operator grant or authentication
mode is created or changed outside disposable local fixtures.

The seven operator mutation paths are person status, independent app review,
launch metadata, app suspension, recorded session ending, activation enqueue and
activation retry. Owner controls include request, DNS proof, edit, cancel,
resubmit, grant/revoke, legacy own listing, detail, portfolio, progress and grant
list/export. Private audit and CSV reads inherit the common operator fence;
their fixed columns, byte/row limits and current-role checks are unchanged.

## Validation and retained failures

- Exact native PostgreSQL **17.11**, owned disposable local cluster, isolated
  schemas and explicit cleanup. No hosted or production database was used.
- Operator baseline regressions: **0/2**; suspended-client mutation and private
  read both wrongly succeeded. Owner baseline regression: **0/1**; a new app
  request wrongly succeeded. Final focused six-suite run: **36/36**.
- Full API suite after the registry correction: **269/269**, no skips.
  That full run precedes the final grant-presentation correction.
- Grant-completion regression: **0/1** before correction. Final affected grant
  suite: **10/10**, no skips. The grant regression delays an actual PostgreSQL
  reply until the actual stored expiry; it does not advance a mocked clock or
  assume a 100 ms operation budget.
- Final API TypeScript check and `git diff --check`: pass. The coordinator's
  integrated final-source run remains separate from these lane results.
- Intermediate validation caught two error-precedence changes introduced by the
  early fence: owner portfolio peer calls must retain `403 first_party_only`, and
  operator-directory peer calls must retain `403 operator_access_denied`.
  Those non-database preconditions now execute before the registry lock. Existing
  expectations were preserved; the tests were not relaxed.
- A finite independent read-only review found no blocker in client-lock order,
  missing-row compatibility, error mapping, rollback or the native wait controls.
  No reviewer rerun is counted as additional coverage.

Reproduction commands use the repository's locked dependencies:

```sh
pnpm --filter @accesslobby/api exec node --import tsx --test --test-concurrency=4 'test/*.test.ts'
pnpm --filter @accesslobby/api exec node --import tsx --test test/application-grants.test.ts
pnpm --filter @accesslobby/api typecheck
git diff --check
```

Native commands require an owned `TEST_DATABASE_URL`; every suite uses its
existing isolated-schema helper. Raw original/final logs and disposable cluster
logs remain outside public Git. Worker active interval begins at observed
`2026-12-03T00:21:48Z`; the coordinator imports the actual closing boundary once.

## Remaining acceptance

Final integrated hosted CI and source-bound image qualification remain required.
No package is selected for installation here. Actual existing-consumer callback,
private IAM/human recovery, affected owner/operator signed-in journeys, current
provider recovery, monitoring delivery, WordPress estate and physical installed
devices retain their own gates. Accepted activation and estate state are preserved.
No protected host, IAM, SMTP, provider, schedule, real account or device was
changed. This source work does not establish production readiness; NO_GO remains.

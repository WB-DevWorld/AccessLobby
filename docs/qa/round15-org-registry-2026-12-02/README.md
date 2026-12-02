# Organization, registry and operator review — 2 December 2026

Relates to #10 and #85. Source baseline: `7ba0d4f42f162aef6a132c91c0077bf4b0a09609`.
This source lane changes no selected runtime artifact, migration, dependency,
identity policy, grant, organization membership, provider, schedule or live data.

## Reproduced correction

The operator's organization invitation history calculated `pendingExpired`
using PostgreSQL `now()`, which is the transaction start time. A real SELECT
queued behind an invitation-table lock could therefore label an already-expired
pending invitation as unexpired once its records became readable.

The query now uses `clock_timestamp()` for this read projection. The stored
invitation remains pending; the read creates no invitation, membership or event.
Accepted invitations remain accepted, and future pending invitations remain
unexpired. This changes neither invitation response authority nor its seven-day
lifetime. The ordinary organization workspace retains its explicit `asOf`
contract.

The new native PostgreSQL regression holds an actual table lock, starts the
authenticated operator read, proves it is blocked through `pg_stat_activity`,
then writes the owned fixture's deadline after the reader's BEGIN and releases
the lock. It uses the database clock and no arbitrary expiry sleep. On the
unchanged query the expiry assertion fails (`false !== true`); on the correction
it passes, including future/accepted and no-mutation controls.

## Three major areas covered

| Area | Result | Evidence |
|---|---|---|
| Organization membership and invitations | Existing implementation verified without a new mutation change | Native owner/administrator/member limits, last-owner concurrency, sorted person locks, seven-day replacement, direct recipient response, foreign scope, cutoff/expiry/session completion fences and audit rollback |
| Owner registry, portfolio and recorded activation progress | Existing implementation verified without a new feature change | Real 25-row keyset/literal-filter portfolio; foreign anchors denied; configuration, independent-review and captured role/person generations; queued/running/failed stages; no private capability disclosure; completion expiry/SID denial |
| Operator investigation, directories and history | One demonstrated expiry-projection correction | Native queued-history regression; existing role/cutoff/session fences, typed target namespace filters, pagination and formula-safe bounded CSV |

## Validation

- PostgreSQL **17.11**, fresh owned local database with per-test isolated schemas:
  **62 API groups pass, zero failures or skips** across organization journeys,
  workspaces, inspection, invitation links, owner authorization/registry,
  directories, activation investigation and audit.
- Focused web organization/invitation/owner/operator/audit suites:
  **31 groups pass, zero failures or skips**. No web source change was needed.
- API `tsc --noEmit -p apps/api/tsconfig.json` passes using the existing locked
  compiler. `git diff --check` passes.
- The new queued-expiry regression was first run against the unchanged query:
  **one expected failure**, then **one pass** after the correction. The complete
  62-group API result includes the new regression once.

Initial API invocation without `TEST_DATABASE_URL` produced fixture setup
failures and environment skips; it is not a product-failure result. The complete
native run above supersedes that incomplete invocation. The local pnpm task
wrapper refused a symlinked task-state directory; the direct existing TypeScript
compiler completed successfully. No lockfile or dependency changed.

The executor disallows Unix sockets and isolates loopback between command
invocations. PostgreSQL and its Node test clients were therefore run together in
one owned subprocess harness with Unix sockets disabled, followed by graceful
database shutdown. This establishes local PostgreSQL behavior only.

## Open acceptance gates

Independent integrated review, exact final-head/main CI and source-bound image
publication remain the coordinator's gates. Actual protected-host rollout,
organization/user acceptance, IAM/provider configuration, independent privileged
recovery, mail/monitoring delivery and required installed-device results remain
separate. These local results do not establish staging or production acceptance.

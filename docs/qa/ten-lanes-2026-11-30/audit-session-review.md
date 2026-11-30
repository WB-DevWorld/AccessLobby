# Audit export and own-session authority review

Review base: `b1ad6c412e5cccdc0f00e9143a063f094ca09b65`.
Branch: `review/account-audit-ten-lanes-20261130`.
Scope: readiness items 10 and 11 only. No live qualification is claimed.

## Item 10: audit filtering, pagination, CSV and current actor

Bounded source review found no audit-export defect requiring a production-code
change. Reviewed the API audit store, operator read transaction, HTTP operator
wrapper, web audit page/download and their parsing and tests.

- Filters use exact allowed keys and types; duplicate/structured query values,
  invalid IDs/cursors/calendar days and unsupported keys are refused. Reference
  search escapes SQL wildcard/escape characters and uses query parameters.
  Pages preserve the reviewed filters and descend by audit ID. Web export
  deliberately removes the visible page cursor.
- Selection is limited to the seven documented event columns, 25 list rows or
  1,000 export rows plus one truncation sentinel. Serialization is capped at
  1 MiB, quotes every cell and prefixes formula operators after whitespace,
  control or format characters. Export writes no new audit row.
- The operator transaction locks the active person and current grants and
  rechecks the verified person/provider/client, browser SID, expiry and cutoff
  around selection/serialization. The HTTP wrapper also checks current operator
  assurance before and after work and performs final request authentication.
- The web download independently checks access, filter shape, upstream MIME,
  byte count/UTF-8, exact quoted column structure, formula safety, row count and
  truncation metadata. It emits a fixed filename, nosniff and private/no-store
  headers without forwarding upstream cookies, filenames or error details.

Added an independent actor-binding regression for both list and CSV: another
provider/subject/client, missing SID, expired token, stale or absent issue time
after a cutoff, another supplied person and an ended browser SID cannot confer
audit read authority. Existing real-query wait regressions separately exercise
an SID ending while audit list/CSV selection waits.

## Item 11: own recorded sessions and personal ending history

Found a transaction-level current-client gap in `AccountSessionsStore.person`.
The HTTP boundary verifies the first-party client before domain work, but the
store previously checked only person/link/cutoff/SID/expiry. A request queued
after preflight could remove receipts and commit an ending/history row after
its stored client became suspended; the final HTTP authentication check could
deny the response only after those writes had committed.

The correction locks and checks the current registry state before the person,
using the application → person → provider-link order used by receipt issuance.
A missing registry row retains the already-verified legacy allowlist behavior.
The verified provider link is held `FOR SHARE`, and list/history also recheck
current authentication after their protected queries before commit. The latter
is store-level completion hardening: the existing final HTTP wrapper already
gated reads, so this review does not claim an existing public read disclosure.

Added regressions for:

- A real uncommitted registry suspension/person-row blocker between preflight
  and the domain transaction. Releasing it must yield401 with unchanged receipt,
  ending, personal-history and operator-audit counts.
- An actual list/history query lock wait followed by a supported browser SID
  ending. The store must return401 instead of its selected metadata.
- A fresh browser sign-in deliberately ending an older association. The old
  capability is refused, while fresh portal/app capabilities and another
  client's capability remain active. An exact retry adds no second history row.

Existing checks retain person-derived scope, foreign-handle refusal, bounded
opaque cursors, safe field projections, a 30-day visible history window, stale
snapshot conflicts, same-origin explicit browser confirmation, rollback on
history-write failure and preservation of fresh sign-ins on exact retries.
Protected web reads and these actions do not issue authentication cookies, so
late responses cannot overwrite or delete a fresh encrypted login cookie.

## Validation

- Node `v24.22.3`; API `tsc --noEmit`: pass after the source correction.
- Existing web audit/session focused tests: 12 pass, 0 fail, 0 skipped:
  `node --import tsx --test test/audit-tools.test.ts test/account-sessions.test.ts`
  from `apps/web`.
- Base-source replay on the coordinator's disposable PostgreSQL17.11: both
  selected regressions fail for the intended assertions. The queued mutation
  changes `{receipts:1,endings:0,history:0,audit:0}` to
  `{receipts:0,endings:1,history:1,audit:0}` after client suspension commits.
  The protected-list wait also returns metadata after its SID ending, failing
  the new completion assertion. That second test stops at its list assertion
  on the base; the corrected run exercises both list and history variants.
  Only `apps/api/src/account-sessions.ts` was temporarily replayed from the
  stated base; the correction was restored in `finally`.
- Corrected own-session/audit feature tests on real disposable PostgreSQL17.11:
  18 pass, 0 fail, 0 skipped:
  `node --import tsx --test test/account-sessions.test.ts test/audit-tools.test.ts`
  from `apps/api`.
- Existing actual-query queued audit regressions on real disposable
  PostgreSQL17.11: 2 pass, 0 fail, 0 skipped:
  `node --import tsx --test --test-name-pattern='queued audit' test/production-read-authorization.test.ts`
  from `apps/api`.

Each database command used the coordinator's `with-pg17.py` wrapper to launch
PostgreSQL and Node in the same executor invocation, provide a disposable
loopback-only connection, and stop/remove only its owned fixture in `finally`.
Tests created and dropped isolated schemas through `openIsolatedDatabase()`.
The wrapper reported `ownedPostgresStopped:true` after each red/green run.

The initial cross-invocation connection attempt was refused before any product
query. That environment failure is excluded from product red/green evidence.
The preliminary audit unit-only run is included in the 18-test feature result,
not an additional unique test count. No broad candidate suite was rerun.

## Limits

This is local source/component review. It does not establish exact-artifact
staging/browser acceptance, native IAM login/logout propagation, installed-device
behavior or production readiness. No live tokens, session endings, role grants,
IAM/SMTP/WordPress settings, deployment, protected lane, external messages or
GitHub writes were used. The registry suspension exists only in a disposable
test fixture, not in a live core-client configuration.

Active UTC intervals (the fixture wait between them is excluded):

- 2026-11-30 17:35:49–17:42:13 UTC.
- 2026-11-30 17:43:24–17:45:35 UTC.

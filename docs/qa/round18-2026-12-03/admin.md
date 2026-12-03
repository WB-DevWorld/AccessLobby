# Round18 owner grants and operator read completion

Relates to #10, #74, #76, #85 and #90. Reviewed source baseline:
`9f15350436f20d09552cb75c5af2c4fb034db0ef`. This lane covers planned areas05
(owner applications/grants) and06 (operator administration/exports).

## Reproduced problems and corrections

| Area | Actual baseline failure | Correction |
|---|---|---|
| Owner grant CSV | A finite grant expired while the final real PostgreSQL COMMIT reply was withheld, but the CSV still reported effectiveStatus active and entryAllowed true. The list already projected expiry after commit. | Serialize the bounded grant CSV after the awaited commit so effective expiry reflects completion. Stored grant status, revocation and app admission remain unchanged. |
| Owner export session | The same final reply crossed the verified owner's bearer deadline, but the private CSV was still returned. | Refuse the read with401 session_ended after that reply. |
| Common operator reads and audit CSV | A verified reader's bearer expired while the final COMMIT reply was withheld, yet the private read returned. | Check bearer expiry after that final reply in the common operator read transaction. The same native regression checks audit list and export separately after correction. |

The added fixture uses real PostgreSQL queries and transactions throughout.
It verifies that COMMIT starts before the selected real deadline, executes the
real commit, then delays delivery of its reply with another PostgreSQL pg_sleep
until that deadline has passed. It checks both database and process clocks;
neither clock nor an authorization result is mocked. This is a controlled delayed
reply, not a claim that PostgreSQL itself blocked the COMMIT statement.

Only read-return behavior changes. Owner/operator roles, current person/provider/
client checks, client/person/grant lock order, cutoffs, session-ending checks,
CSV columns/formula defense, byte/row limits and trusted internal reads remain.
Mutation paths are untouched; no committed action is represented as rolled back
and no uncertain action is retried. This does not make session or role revocation
instantaneous across response transmission or every peer session.

## Actual validation

- New native regression baseline: **0/3 passed**, all three fail before the
  two runtime-module corrections. Original failure log retained outside Git.
- Corrected focused regressions: **3/3 passed**, no skips. The operator group
  proceeds through both list and CSV refusal, then confirms fresh authenticated
  reads still work. Owner controls preserve the stored grant and confirm actual
  application entry denies the expired assignment.
- Nine affected native API suites: **55/55 passed**, no skips, on owned
  PostgreSQL **17.11**. These include owner authorization/portfolio/grants,
  operator reads/mutations/client fences, application launch, grant directories,
  audit CSV and organization investigation. Read-only denial adds no audit row.
- Eleven existing affected web suites: **65/65 passed**, no skips, covering
  owner/operator models, actions and CSV transport/format/privacy boundaries.
  Web source is unchanged.
- API TypeScript check and git diff --check pass.

Each native invocation creates a new disposable loopback-only cluster within
the same execution namespace and stops it in finally. Tests use isolated
schemas and their existing close/drop helper; local fixture logs/data directories
are retained outside public Git. The initially supplied cross-command port
refused connections before the test began; that setup failure is not counted as
a source regression. A preliminary local wrapper also stopped before tests
because its optional pg_isready binary was absent. The working same-execution
wrapper uses the pinned native tools already supplied by the coordinator.

Focused native command, with TEST_DATABASE_URL supplied by that owned wrapper:

```sh
node --import tsx --test --test-concurrency=2 --test-name-pattern='real commit reply' test/application-grants.test.ts test/audit-tools.test.ts
```

The broad native command uses test-concurrency4 and the nine suites named in
the validation results. Locked dependencies were reused without changes.

## Acceptance limits

These are local source/native-database checks. Exact integrated head/main CI,
source-bound image publication and deliberately selected installed journeys
remain separate. No host, IAM, operator grant, real account, SMTP, provider,
schedule, WordPress data, migration, dependency or runtime pin changed. The
historical consumer callback502, unselected IAM26.8.2 and real human/host/device
gates remain outside this lane. No message was sent; production stays NO_GO.

The coordinator owns CURRENT-WORK, canonical ledgers, integration and the final
observed shared-clock boundary; parallel overlap must count once.

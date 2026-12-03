# Round18 — recorded sessions and organization invitations

Baseline actual main: `9f15350436f20d09552cb75c5af2c4fb034db0ef`.
Relates to #10, #76, #85 and #90. This lane covers planned areas03 and04.

| Area | Concrete result | Scope |
|---|---|---|
| Recorded sessions, ending and personal history | Fixed uninspected/repeated continuation links, session rows outside the requested keyset and incomplete action acknowledgements | Native web models/actions; PostgreSQL authority, snapshot/retry, fresh-session survival and history behavior verified |
| Organizations and invitations | Invitation response refuses accepted-but-incomplete replies while preserving completed200/201 responses; existing membership, last-owner, recipient, expiry, rollback and transaction fences verify | Owned PostgreSQL and native web fixtures; no real organization or invitation changed |

## Reproduced failures and correction

Before the correction, the ordinary recorded-session and personal-history
parsers accepted any UUID as `nextCursor`, including on an empty or short page.
The session parser accepted reverse order and rows at/before the page requested.
Consequently a malformed upstream page could provide a continuation that skipped
uninspected records, repeated a page or represented an empty page as resumable.
The controlled regression uses the exact current source, including the pages'
normal native parser/continuation boundary.

Continuation now requires the last inspected canonical identifier on a full
25-row page. Recorded sessions preserve the API's strict ascending UUID keyset
and its requested anchor. History uses opaque event handles; it does not impose
UUID ordering on the database's independent descending event sequence. It
rejects a repeated anchor and duplicate identifiers. Both server-rendered pages
pass the requested anchor to their parser; an invalid reply uses the existing
unavailable state without inventing results or a navigation link.

Recorded-session ending and invitation response also previously treated every
successful2xx status as completed work. A controlled202 acknowledgement with a
plausible body produced an ended/accepted/declined notice. They now accept only
their existing completed native statuses:200 for session ending, and200/201 for
invitation response. The existing Nest POST genuinely uses201, confirmed by
its response execution and the current onboarding smoke expectation. That
compatibility remains covered by positive accept/decline cases. A202/partial
response retains the existing unconfirmed-result message and never retries.

Four regression groups fail against unchanged baseline code: **11 pass,
4 fail** among15 focused groups. With the corrections, those same15 pass. The
malformed responses and incomplete acknowledgements are owned local fixtures;
this is no claim that the protected deployment returned such a response.

## Validation and preserved boundaries

- **25 web groups pass**, zero failures/skips: account sessions/query,
  direct invitation links/actions and organization workspace/invitation actions.
  This includes all four new regression groups once.
- **43 existing native API groups pass**, zero failures/skips: account sessions,
  organizations, authenticated organization journeys/workspaces, direct
  invitation links, and identity/invitation completion. These verify current
  authority, recipient binding, last-owner safety, deadline rollback, client
  invalidation/serialization and independent recorded-session survival.
- Web TypeScript checking and `git diff --check` pass.

The native run uses a newly owned PostgreSQL **17.11** cluster and isolated
schemas in the same execution namespace as the tests. It migrated once before
the suite and stopped cleanly afterward; server/stop logs confirm shutdown.
An earlier direct shared-port attempt was refused before database contact
because execution namespaces isolate loopback. An earlier pnpm `tsx` CLI attempt
was refused by its IPC socket setup; direct `node --import tsx` provides the
supported no-IPC invocation. Neither setup failure is relabeled a product failure
or a passing database test. Existing exact-lock dependencies were reused;
local pnpm11.25.0 remains distinct from declared hosted11.19.0.

No API authority, shared client fence, schema/migration, durable identity,
operator grant, live session, IAM/realm, mail, WordPress, provider, backup,
schedule, runtime pin or physical device changed. The coordinator owns the
shared CURRENT-WORK/clock/ledgers and exact integrated-source qualification.
Hosted head/main/publication and affected installed human journeys remain
separate. Production remains **NO_GO**.

Observed lane start: `2026-12-03T11:53:03Z`.
Validation/documentation boundary: `2026-12-03T12:01:13Z`.
The coordinator records the subsequent commit/review boundary and accounts for
parallel work by UTC union once.

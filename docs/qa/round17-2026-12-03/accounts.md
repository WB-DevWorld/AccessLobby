# Organization transaction client fences and session review

Baseline: qualified main `b3e6ac1b03f130a8701e689464a87805925e5ffd`.
Relates to #10, #76, #85 and #90. The shared calling-client fence is supplied
by coordinator commit `47c29e0c1124d76c0df7b1967f5b0a55ee7f2314`.

| Major area | Result | Evidence limit |
|---|---|---|
| Own/operator recorded sessions, endings and personal history | Existing authority, snapshots, exact retry, fresh-browser/client survival, expiry, outage/completion and atomic-event controls verified without a new session-store change | Native PostgreSQL tests; no actual user's session was ended |
| Organizations, invitations, membership and last-owner safety | Reproduced calling-client transaction gap corrected; existing person/session/role/last-owner controls preserved | Native queued invalidation and commit serialization; no real membership or invitation changed |

## Reproduced domain-commit gap

The HTTP wrapper verifies the calling client before invoking domain work and
checks authentication again after that work. Organization mutations committed
their own transaction without fencing the client's current registry record.
Consequently a client invalidated after HTTP preflight could still commit an
organization mutation; a later failed response check could not roll it back.
The direct invitation store used the same unfenced self-service person helper.

Two native PostgreSQL 17.11 regression groups fail against the unchanged
domain stores: a queued organization creation succeeds after client suspension
wins, and a queued intended-recipient invitation read returns its data. These
tests model the preflight-to-transaction boundary directly; they are not a live
exploit or proof that an unsupported caller can forge the HTTP verified actor.
The first attempted test invocation failed before loading the suite because
`tsx` was resolved from the workspace root; using the API package's working
directory corrected that harness setup. That setup failure is not a product
failure or the regression reproduction.

## Correction and preserved behavior

Authenticated organization transactions now take the shared registry client
lock before organization/person locks. An existing row must remain active and
first-party. The row's share lock remains held through mutation, event write
and commit. Internal existing no-bearer callers retain their existing behavior,
and an absent row retains the already-verified HTTP legacy allowlist contract.

Direct invitation transactions take the same first-party client fence before
organization/invitation/person locks. `lockSelfServicePerson` rechecks the
fence, and personal application-assignment reads acquire it before application
and person rows. Existing error classes remain compatible: invalidated clients
produce `401 session_ended`; existing first-party, person/link, cutoff, session,
expiry and membership errors retain their separate meanings.

New native controls cover all seven existing organization mutation forms,
direct invitation get/accept/decline, unchanged state/events after refusal, and
the opposite ordering. In that positive ordering a valid invitation waits on
its real event-table lock while a second backend's client invalidation waits
on the held registry row. After the authorized transaction commits, invalidation
completes and the next organization read is refused. The final serialization
fixture observes that exact invalidator backend PID, avoiding attribution to
an unrelated concurrent query.

These changes add no organization, application, IAM or peer-local authority.
Seven-day invitation behavior, deliberate response, last-owner protection,
independent app grants and existing account/session meanings are unchanged.

## Validation

- **67 native API groups pass**, zero failures/skips: account sessions,
  operator session inspection, peer completion, durable revocation,
  organizations, authenticated organization journeys/workspaces,
  identity/invitation completion, direct invitation links and personal
  application access. The three new groups are included once in this count.
- **24 focused web groups pass**, zero failures/skips: account sessions/query,
  session inspection, organization workspace/invitation actions and direct
  invitation links. Web source did not change in this lane.
- The final exact-backend serialization fixture passes its focused rerun after
  replacing its earlier query-text-only wait observation. No runtime code or
  assertion was loosened.
- API TypeScript checking and `git diff --check` pass.

The native runner used a fresh owned PostgreSQL **17.11** cluster and isolated
schemas, then shut the cluster down cleanly. No existing database was used.
Raw command and PostgreSQL logs remain in scratch evidence outside Git.

Observed lane start: `2026-12-03T00:21:38Z`. Verification checkpoint:
`2026-12-03T00:28:57Z`. The coordinator records the subsequent review/commit stop
and imports worker intervals into the existing shared union clock once.

Exact integrated-head/main CI, source-bound publication and affected actual
host/human journeys remain separate gates. No protected host, IAM, WordPress,
mailbox, provider, backup, schedule, migration, grant or physical device changed.
Production remains **NO_GO**.

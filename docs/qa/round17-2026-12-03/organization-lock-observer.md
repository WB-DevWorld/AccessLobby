# Exact organization lock-stage observation

Integrated source: `23ffbd9` after the calling-client transaction fences.
Relates to #10, #76, #85 and #90. This follow-up changes one native test file;
no application, database migration, runtime timeout or authorization code changes.

## Retained integration failure and causal control

The first aggregate result passed 266 of 267 API groups but failed the existing
organization private-read completion group's assertion that its observed
blocked query named the expected invitation/membership table. The group's
final ended-session refusal did not execute for that failed case. The original
aggregate did not capture the observed query text; its failure remains recorded.
A diagnostic full API rerun passed 267/267 without a runtime correction. That
rerun does not erase or explain away the earlier failure.

A new deterministic PostgreSQL 17.11 control reproduces a concrete observer
race. One native observer transaction snapshots the owned reader's preceding
`SELECT 1 AS preceding_native_query`. The reader then genuinely waits on an
access-exclusive lock over `organization_invitations`; its exact backend and
ungranted relation lock are confirmed independently. The old helper's next
query finds that reader through current `pg_blocking_pids`, with current
`wait_event_type=Lock`, but returns its earlier snapshotted query text.

The causal control passes only actual native database results to the helper.
It clears the deliberately held activity snapshot after poll one to model the
fresh statement snapshots of normal pool polling. With the old helper the same
expected-table assertion fails because it accepts the earlier query immediately.
With the correction it requires the second, correctly attributed observation.
No activity rows or blocking results are fabricated. This demonstrates a
mechanism consistent with the integration failure; the original missing query
text is not retrospectively invented.

## Stronger precondition, unchanged completion checks

The bounded lock observer now requires the expected query phase before returning.
For every table-lock control in this file it additionally requires the exact
backend captured from that operation's real checked-out connection and an
actual ungranted relation lock on the intended `$regclass`. Current blocker
and lock state alone cannot make stale query text satisfy the phase check.
The existing 200-poll/10-millisecond observation bound remains unchanged.

These stronger prerequisites apply to event-write rollback, client-invalidation
serialization, private-read SID completion and real bearer-expiry controls.
The original table-name assertions, final `401 session_ended`, unchanged state
and event assertions, last-owner checks and sorted-person-lock proof remain.
Failure to observe the required phase still fails with bounded diagnostics.

## Local validation

- The new native activity-snapshot control fails before the observer correction
  at the expected-table assertion, then passes after it.
- All **10 organization-journey groups pass**, with zero failures/skips, including
  the new control and all existing completion/authority assertions.
- API TypeScript checking and `git diff --check` pass.
- The final expiry-control observer extension is checked separately after the
  ten-group run; the coordinator performs the final integrated PostgreSQL suite.

The owned local PostgreSQL 17.11 cluster is shut down after each invocation.
Raw logs and the retained initial aggregate remain outside Git. Exact integrated
CI, publication and live/human acceptance remain separate gates; no host or real
user state changed. Production remains **NO_GO**.

Observed follow-up start: `2026-12-03T00:31:30Z`. The coordinator records the final
review/commit boundary in the existing union clock.

# Round19 — own-session and history read completion

Baseline actual main: `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`, tree
`06f7836cabe2eb8832e70e32125ebd8017f15cda`.
Relates to #10, #76, #85 and #90. This continues the existing account and
owned-session/history work, without adding an authentication method or authority.

## Observed failure

Both `AccountSessionsStore.list` and `history` checked the bearer immediately
before awaiting `COMMIT`. If delivery of that final successful database reply
crossed the bearer's absolute expiry, they still returned the selected private
session/history records from their native store interface.

Two native PostgreSQL17.11 regression groups reproduce the gap against unchanged
3b source: **0 pass,2 fail**, each with `Missing expected rejection`. Each test
creates an owned person/provider mapping and participating app receipt. The
history case also creates an owned ordinary ending. The existing shared
`delayedCommitReply` fixture sends the real COMMIT, verifies the deadline was
still current when it began, and delays only response delivery using the real
database clock/`pg_sleep`. No authentication clock or SQL result is mocked.

The observed scope is native store result delivery. The HTTP `withPerson`
wrapper retains its additional authentication barrier; this local reproduction
establishes no HTTP bypass or result from the protected deployment.

## Correction and verification

The two read-only paths now recheck absolute bearer expiry immediately after
the awaited COMMIT reply, before returning their private projection. An elapsed
deadline produces the existing401 `account_session_unauthorized` error.
Receipt-ending mutations and exact-retry semantics retain their existing paths.
A read refusal changes no receipt, ending, history or operator-audit record.
Current unexpired authentication can still inspect the same owned records.

- **16 native API groups pass**, zero failures/skips: the two new final-reply
  regressions and fourteen existing account-session groups. These preserve
  scoped pagination/search, foreign-person refusal, snapshots, exact retry,
  fresh-browser/other-client survival, current client/SID/cutoff, expiry during
  actual query/cleanup waits, atomic ending/history and bounded retention.
- API TypeScript checking passes with the exact existing locked dependency tree.
- `git diff --check` passes.

Invocation from the repository root:

```sh
python3 /workspace/scratch/ea2865d06b29/r18-runtime/run-with-postgres.py \
  --repo /workspace/scratch/ea2865d06b29/r19-accounts -- bash -c \
  'cd apps/api && node --import tsx --test test/account-read-completion.integration.test.ts test/account-sessions.test.ts && node node_modules/typescript/bin/tsc --noEmit'
```

The runner creates a unique owned PostgreSQL17.11 cluster/free loopback port,
migrates the disposable database and runs the suite in the same execution
namespace. Both baseline-failure and corrected-run server/stop logs confirm
clean shutdown. Raw fixture logs remain in scratch outside public Git.

This check concerns absolute expiry at the store's completion boundary; ongoing
concurrent revocation after locks are released retains the existing request-time
contract. Hosted exact-source CI, source-bound images and actual installed/human
account/session acceptance remain separate gates. No live host, account, grant,
IAM/realm/SMTP policy, WordPress, provider, backup, schedule, runtime pin,
physical device, dependency/lockfile or schema/migration changed.
Production remains **NO_GO**.

Observed lane start: `2026-12-03T16:40:40Z`.
Validation/documentation boundary: `2026-12-03T16:44:54Z`.
The coordinator owns shared CURRENT-WORK/clock updates and counts overlapping
worker intervals by UTC union once.

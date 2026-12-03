# Round17 authentication and own-authentication policy

Baseline: `b3e6ac1b03f130a8701e689464a87805925e5ffd`.
The previously authored speculative-callback correction
`a26ddcc908e80b90cb726fb49ec988b0a355d313` is imported and preserved. Its
work is not counted as a newly authored correction in this record.

## Native account authentication and callback continuity

Two reproduced gaps are corrected:

- The web and API accepted signed `iat` values beyond their existing five-second
  clock tolerance. The API also treated a present malformed issue time as though
  it were absent. Since current person-authentication cutoffs compare against
  issue time, an unsupported future value could satisfy a subsequently raised
  cutoff. The web and API now reject present issue times unless they are safe,
  nonnegative integers no later than the current second plus five. The reference
  consumer is handled separately by the integration lane. This is not evidence
  that the live native issuer actually issued a future-dated token.
- Callback query parsing selected only the first `state` and `code`. Repeated
  fields, including identical values, could therefore consume the one-time
  code. The callback now requires exactly one of each before unsealing the
  challenge or contacting the issuer. A refused callback writes no cookies;
  the original unambiguous callback can still complete using its pending code.

Existing signed subject/client/audience/nonce/session binding, absolute bearer
expiry, five-second clock tolerance, and absent-only legacy access-token `iat`
compatibility remain in force. No token-age ceiling is introduced. Previously
accepted HEAD/speculative-callback and delayed failed-callback cookie custody
controls remain present.

Before the signed-time correction, the new web signed-JWKS group failed and two
API auth/token tests failed. After correction the focused web auth set passes
30 tests and the API auth/token set passes all four tests. These are actual
owned loopback HTTP/JWKS signatures, not replacement JWT-verification logic.

The production Next callback fixture retains the pre-correction result
[5/6 groups](auth-native-before.json) and the corrected result
[6/6 groups](auth-native-after.json). The new group tests differing and identical
duplicate `state` and `code` parameters, unchanged cookies, zero discovery/code
exchange on refusal, and subsequent successful single-parameter completion.
The fixture uses a synthetic API and signed owned loopback OIDC; it explicitly
establishes no native IAM, host, human or production acceptance.

Final full web component suite: **267 passed, zero failed/skipped**. API and web
typechecks pass; production Next builds pass before and after the callback
correction. Root's aggregate PostgreSQL run remains the separate database gate.

## AccessLobby-owned authentication and recovery boundaries

The existing own-authentication realm reconciler used POSIX `[:space:]` while
claiming to accept only JSON whitespace around an exact empty inventory. POSIX
whitespace also admits vertical-tab and form-feed. Eight process subcases proved
that either provider or user-storage inventories with those invalid bytes were
accepted before correction. The guard now admits only JSON SP/HT/CR/LF. All
seven reconciliation process tests pass, including those eight refusals,
legitimate whitespace, broker/storage refusal before writes, post-update
inventory rechecks and private native-CLI configuration cleanup. `bash -n` passes.

This is a bounded whitespace correction to the native-CLI output guard, not a
general arbitrary-output JSON-parser certification; inherited shell command
substitution limitations are outside this claim. No provider is removed and no
live realm policy is changed.

The signed-out recovery page remains readable without calling identity services;
it accurately directs users to the native recovery action **if offered**.
Registration feature-gating and ordinary/switch authentication remain verified
by the existing auth suite. Actual delivered registration/verification/reset,
controlled human recovery, private native-console and enrolled MFA acceptance
remain separate gates. No mail was submitted, upstream provider configured,
user merged, WordPress setting changed, or host action performed.

## Independent review and observed time

The integration agent independently reviewed the web/API issue-time guards,
exact inventory-whitespace change and duplicate callback handling; no blocker
was found within these changes. It independently ran seven OIDC, four API
auth/token and seven own-authentication process tests successfully and inspected
the retained native before/after reports. Review made no source changes.

Observed UTC author work began `2026-12-03T00:21:28Z`; completed test observation
was `2026-12-03T00:28:57Z`. The coordinator receives the final closed worker
boundary separately and owns the shared union clock. Build/test execution was
attended alongside source analysis and independent reviews; no background
clock accrual is claimed.

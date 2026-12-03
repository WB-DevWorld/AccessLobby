# Round17 integration continuation — 3 December 2026

Relates to #59, #85 and #90. Baseline `b3e6ac1b03f130a8701e689464a87805925e5ffd`.
This records two integration areas and preserves prior unpublished work. The
coordinator owns the shared status, clock and release decision.

## Explicit reference-consumer linking and signed issue time

The existing consumer asked the issuer for `prompt=login` when connecting an
older local account, but did not require `max_age=0` or inspect the signed
`auth_time`. The flow recorded only the local account ID, so a different
older-app session for that same account could finish it. Native loopback HTTP
with real signed ID/access tokens reproduced three failure groups: omitted
freshness parameter, missing freshness proof accepted with303, and a replacement
local-session cookie accepted with303. Normal issuer behavior was not claimed
to be malicious; the consumer lacked the required proof at its own boundary.

The linking-only request now requires fresh authentication, records its start
and exact captured local handle, validates signed `auth_time` within the flow
with the existing five-second tolerance, and checks that same local handle
immediately before binding. Missing/stale/future/noninteger authentication times
cannot link. Positive current authentication still binds the existing local ID,
and later ordinary login uses the link through normal SSO. No email matching
or peer-local resource permission changes were introduced.

A fourth reproduced failure group accepted a signed ID token issued60seconds
in the future. ID and present access `iat` now require safe nonnegative integer
timestamps no more than five seconds in the future, aligned with the web/API
correction. Optional absent access-token `iat` compatibility is retained. The
five-second positive boundary remains accepted; no maximum token age is added.

The focused signed OIDC/protocol suite passes11tests. The complete consumer
suite passes83tests, zero failures/skips. `round17_auth` independently reviewed
the final source and found no blocker. These are owned local HTTP/signed-token
fixtures, not an installed native IAM callback or production proof. Invalid
freshness retains the existing generic callback failure response; all failed
cases issue no local session cookie and leave account links absent.

## Preserved WordPress status correction

Earlier same-baseline unpublished commit
`b0091255352463dba25aa82036567a02ae8e61e6` already fixes the positive-status
expiry/cadence gap found in this continuation. Its patch was reviewed without
creating another competing implementation. A positive response must have a
future integer expiry at or below the stored expiry and an integer cadence
from1through30seconds. Tightening persists. Invalid positives preserve only
the existing strictly less-than90second grace and cannot renew last success.
Old stored state without a cadence defaults30; captured-token retirement and
deliberate local logout retain their distinct cookie behavior.

Independent native PHP8.4.27 runs on that exact preserved commit pass all24
receipt/clock cases and all4captured-cookie/explicit-logout cases. The runtime
was reused read-only from the previously verified Debian extraction. The real
reconciler, store and authenticated sealing execute while WordPress, transport
and database boundaries remain simulated. PHPUnit/PHPStan/full native HTTPS
WordPress and real browser cookie arrival were not run by this continuation.
The prior raw proof and original failure evidence remain preserved.

## Remaining gates

Exact integrated immutable-source qualification, source-bound publication and
compatible installed-artifact readback remain required. The independent
consumer's existing accepted activation is preserved; its genuine hosted
Code+PKCE/admission/local-resource acceptance is still separate. Unresolved
WordPress issue59 estate qualification and actual installed-core cookie arrival
remain open. No host, IAM, WordPress configuration, user/order/mapping, SMTP,
provider, schedule, grant or real activation changed. Production remains NO_GO.

Structured counts and observed UTC boundaries are in `integrations.json`.

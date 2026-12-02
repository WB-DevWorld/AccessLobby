# Identity and account web boundaries — 2 December 2026

Relates to #10 and #85. Baseline PR110 head
448d5abf73c82d1bd8f7dc9d745a903aa6e04888.

## Reproduced and corrected

1. Next automatically routed HEAD callbacks through GET, exchanging a real
   one-time code and writing browser state for a metadata request. HEAD now
   returns private/no-store204 before reading cookies or contacting the issuer.
   The production test then completes the unchanged genuine GET, proving HEAD
   did not consume that code.
2. A failed callback unconditionally deleted the pending challenge and, after
   token exchange, deleted session/context cookies. An old callback held at its
   synthetic API read could therefore erase a newer genuine Code+PKCE login
   when its eventual account-restricted response arrived. Failure responses
   now write no cookies. They grant no authority. Existing signed/expiry,
   account/receipt and current API authorization checks remain; successful
   callbacks and deliberate logout retain their existing behavior.
3. Protected web identity reads, account resolution, identityApi mutations and
   shared-ending acknowledgements followed redirects. An HTTP307 could move a
   private organization mutation body to another origin, or substitute a
   foreign account/ending response. These calls now use redirect:error.
   Redirected mutation delivery is treated as unconfirmed, never success.

The original production HTTP fixture failed all four groups before the source
change. Two independent real-HTTP redirect regressions also failed before the
change (three Node test failures including their parent group).
The original report is retained separately from the corrected report.

## Executed validation

| Check | Result |
|---|---|
|Full web component/protocol suite|256 pass, zero skips|
|Existing API auth/request-budget pure suites|19 pass, unchanged API source|
|Focused signed protocol/expiry/landing/logout/redirect suites|21 pass|
|Production Next build and web TypeScript|Pass|
|Real production Next HTTP fixture|4 pass|
|Diff whitespace check|Pass|

The HTTP fixture uses an owned loopback issuer, real signed RS256 tokens/JWKS,
S256 verification, sealed web cookies, a synthetic API and native form POSTs.
It holds an actual old callback, completes a fresh genuine login, selects a
context through the native action and starts another challenge before releasing
the old refusal. The fresh session, context and challenge survive without a
Set-Cookie response. A separate unrelated-state refusal preserves the same
browser state. The redirected native organization body reaches no foreign
fixture after the fix. No private codes/tokens/cookies are retained in reports.

Signed issuer/audience/client/subject/nonce checks, bearer and receipt cutoffs,
absent-only receipt compatibility, current session/private authorization and
explicit logout remain verified without broad API changes. This correction
does not add a distributed last-writer policy for concurrent successful
callbacks; it addresses failures and metadata probes without creating another
authentication state store.

The new production script is infra/scripts/round16-web-auth-smoke.mjs.
The coordinator should attach it to the existing production-build verify job
with its owned report artifacts. Hosted/native-engine and actual API/PG
qualification remain separate; these local proofs establish no host or physical
device acceptance. No host, IAM, WordPress, mail, grant, policy, migration,
dependency, runtime pin or schedule changed. Production remains NO_GO.

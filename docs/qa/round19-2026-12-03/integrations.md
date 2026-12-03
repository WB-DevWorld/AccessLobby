# Round19 — independent consumer and WordPress local proof

Baseline actual main `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`, tree
`06f7836cabe2eb8832e70e32125ebd8017f15cda`. This continues existing consumer/WordPress readiness work; it selects
no image/plugin installation or protected-host action. The deployed callback502
has no new accepted replacement or diagnosed cause. Accepted activation9057 is
not requeued or recreated.

## Consumer shared-logout acknowledgement

The signed loopback regression used actual consumer login and a local API that
returned202 with the expected completed-ending JSON. Baseline source incorrectly
proceeded to issuer logout rather than reporting the unconfirmed shared ending.
The original test exited1 with the expected-versus-actual redirect assertion.

The consumer now accepts a completed shared-ending marker only onHTTP200.
Existing absent-endpoint404 compatibility remains explicit. HTTP202/206 cannot
confirm completion even when their bodies contain `ended:true`. The captured
local app session is still retired; an independent person's local session stays
usable. Redirect refusal, delayed-cookie custody, in-flight callback cancellation
and both logout choices remain intact.

Actual local validation with lockedjose6.2.12:

```sh
node --test test/http-boundaries.integration.test.mjs
node --test test/*.test.mjs
```

Run from `examples/reference-consumer`: **11/11** focused and **85/85** complete
test nodes passed. The complete suite took35.888seconds. The new group executes
HTTP200/404 positive controls and202/206 refusals through separate signed
loopback fixtures. Node syntax checks and `git diff --check` also pass.

## WordPress captured local-session completion

Source inspection found that the controller checked local WordPress proof
before awaiting the real OIDC discovery/token/JWKS/identity/admission work, then
went directly to local account resolution/linking or unlinking. A captured local
session could expire or be revoked during that I/O while the new AccessLobby
proof remained current. Round18's token/receipt-expiry fence does not validate
the separate local WordPress session.

The existing exact-person/token/session check is factored without changing its
initial denial rules and called again after OIDC completion, before any local
mapping operation. A fresh AccessLobby authentication does not replace current
proof of the existing local account. Ordinary login also retains the original
`local_session_changed` refusal when local authentication appears.

Six new mandatory PHP-process cases invoke the actual private controller callback
through reflection, real OIDC/HTTP/prefixedJWT validation and actual store entry.
Generated RSA-signed tokens remain valid while controlled WordPress transport
advances the local clock or revokes the captured local token. Link and unlink
each have a positive case, an expiry-during-identity case, and a
revocation-during-admission case. The fixture requires two local verifications,
exactly one identity and admission request, and no mapping entry on refusal.
A fake database deliberately stops positive cases at the real store mapping-lock
entry; the test does not establish persisted WordPress database atomicity.

**Local PHP execution: NOT RUN.** No PHP executable is present in the known
runtime paths. No original native PHP failure or corrected native pass is
invented. `ControllerLocalProofTest` adds no skip and runs in the existing
mandatory hosted PHP8.3/8.4/8.5 Composer matrix. Syntax, analyzer, coding/security,
existing integration/HTTPS and packaging checks remain required for exact-source
qualification before acceptance.

For a genuine before/fixed comparison when native PHP is available, the fixture
also accepts an explicitly staged original Controller as its second argument:

```sh
git show 3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22:integrations/wordpress/src/Controller.php > "$ALWP_CONTROLLER_FIXTURE_DIR/Controller.php"
php tests/controller-local-proof.php link_expires "$ALWP_CONTROLLER_FIXTURE_DIR/Controller.php"
php tests/controller-local-proof.php link_expires
```

Use a fresh disposable directory outside every checkout. The baseline is expected
to exit1 with parsed fixture JSON `passed:false`, `error:owned_mapping_boundary`,
one local verification, one mapping entry and one identity/admission request;
an unrelated PHP/setup failure does not reproduce the defect. The fixed case
must exit0 with `invalid_local_proof`, two local verifications, zero mapping
entries and the same successful upstream counts. These commands were not run
locally and their expected results are not reported as observations. No product
source fork is committed; the default mandatory tests load current plugin code.

No real WordPress user, mapping, role, order, email, IAM/SMTP policy, provider,
schedule, configuration, activation or host fixture changed. This source boundary
does not prove atomic expiry throughout every later WordPress database operation,
installed estate acceptance, real shared logout, inbox delivery or production
readiness. Root owns shared CURRENT-WORK, qualification, clock and publication.

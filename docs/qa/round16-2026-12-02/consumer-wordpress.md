# Round16 consumer and WordPress boundary corrections

Relates to #59, #85 and #90. Baseline is published PR110 head448d5abf.
These two major lanes introduce no new application scope, runtime pin,
dependency, migration, identity mapping or live estate change.

## Consumer API response origins

The consumer already refused token/receipt/shared-ending redirects, but its
identity, app-admission and membership GETs still followed redirects. A separate
owned HTTP origin could therefore return matching unsigned contracts that the
consumer treated as facts from the configured API. Three real local HTTP groups
fail on the unchanged source: the callback accepts a redirected identity reply
and issues a setup handle; the admission and membership helpers accept the
redirected matching contracts. Each request now uses redirect:error. The new
regressions prove refusal before contacting that destination, no callback cookie
or redirect, and no fallback to another authority. Other bearer/issuer/nonce/
receipt/local-account/resource checks are unchanged.

The full consumer suite passes77tests, zero failures/skips. Its signed OIDC/API
fixture is disposable local evidence, not a genuine native IAM/live callback.

## Automatic WordPress retirement and newer cookies

The reconciler correctly destroyed only its captured old token/association,
but then called wp_clear_auth_cookie. A late automatic denial could therefore
send deletion headers after a newer browser login had been established. Three
actual PHP process cases reproduce the failure for inactive status, invalid
capability and a missing old connector association. The correction retires the
captured server records without emitting cookie deletion. A retained browser
cookie cannot revive that destroyed WordPress token.

The new native PHP fixture uses the real reconciler, Store and authenticated
private crypto, with owned simulated WordPress/database/transport boundaries.
It proves old-token destruction, old association removal, unchanged fresh
association, fresh-user7 verification and no automatic cookie-clearing call.
An independent explicit Sessions::local_logout control passes before and after:
that deliberate action still destroys its token and clears the cookie once.
The existing14 receipt/clock cases retain exact expiry, rollback and strict
less-than90second grace behavior. All18 process cases and35 PHP source lints
pass. The new4-case wrapper is discovered by the existing PHPUnit suite.

The first scaffold invocation used the wrong prepared-query argument and lacked
an audit hook stub. Those fixture defects were corrected before recording the
three product red/green failures; they are not counted as product defects.

## Native runtime custody and further checks

PHP8.4.27 was extracted privately from the official Debian trixie archive.
The existing Debian archive keyring validates three InRelease signatures;
Packages.xz matches the signed release size/SHA256. Every extracted .deb matches
its index size/SHA256 and package/version/amd64 metadata. No global package or
repository lock changed. The structured evidence records immutable identities.
WordPress fixture safety Python5cases and Node browser-diagnostic2cases pass.
The first diagnostic invocation lacked a Playwright-downloaded browser; its
original failure is retained. Selecting the existing owned Chromium binary
through the fixture's ALWP_CHROMIUM option then passed both actual groups.

Exact integrated hosted/native PHP/WordPress jobs, browser cookie-arrival
qualification on installed WordPress and actual estate acceptance remain
required. No Docker engine was locally available and no live host, WordPress,
mail or provider was contacted. The legitimate training cohort remains intact.
Production remains NO_GO. Root coordinates the shared CURRENT-WORK update.

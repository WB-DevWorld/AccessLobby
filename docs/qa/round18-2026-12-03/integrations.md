# Round18 — independent consumer and WordPress boundaries

Baseline: actual main `9f15350436f20d09552cb75c5af2c4fb034db0ef`, tree
`f29787014945cee62ea5f5462b4b0efbe7349e57`. This is scoped source work under
areas07/08 of the existing readiness mission. It changes no selected image,
provider, IAM/SMTP policy, app/client, WordPress installation or real account.

## Independent consumer callback

A genuine signed loopback Code+PKCE regression demonstrated that an ambiguous
callback containing the same `state` twice returned303 and entered local account
choice. The expected result is400 before exchanging a code. The original run
failed:10 passing,2 failing test nodes (the new subtest and its parent), exit1.
The fixture checks actual token-exchange and identity-request counters and
ensures generated codes/tokens never enter the child process logs.

The callback now requires exactly one `state` and one `code`. Four cases cover
repeated state/code with both identical and different values. Every ambiguous
response returns400 without a token exchange, identity resolution, cookie or
redirect. Existing single-value success, audience/nonce/expiry, fresh linking,
captured old-session proof and signed issue-time controls remain.

Validation with the exact locked `jose`6.2.12 dependency:

```sh
node --test test/oidc-protocol.integration.test.mjs
node --test test/*.test.mjs
```

Run from `examples/reference-consumer`. Results: **12/12** focused test nodes
and **84/84** complete consumer test nodes pass. The complete run took
37.039seconds. These owned local processes do not reproduce or supersede the
historical deployed consumer callback502, establish its cause, or accept its
real local-account/resource-authority journey. The accepted activation is not
requeued or recreated.

## WordPress OIDC completion

Source inspection found that the JWT decoder's five-second expiry tolerance
could reach `TokenValidator.authentication`, which checked expiry type but not
current validity. `Oidc.callback` could also finish awaited identity/admission
work after a previously verified ID/access token or negotiated receipt expired,
and return that identity to the controller. The controller calls `Store.resolve`
before session establishment; session-establishment refusal alone is therefore
too late to prevent every local resolution/link/provisioning action.

Authentication now requires both signed ID/access expiries to be strictly in
the future. OIDC completion rechecks both token deadlines and any negotiated
receipt after the final admission response, and refuses a clock earlier than
callback start. The refusal occurs before returning an identity to the local
controller. This does not claim atomic expiry fencing through every subsequent
WordPress database operation or accept live identity/account mutation.

The added `OidcCompletionTest` is part of the existing mandatory Composer test
suite, without a skip condition. Eight separate PHP-process cases execute the
real prefixed JWT validator, OIDC and HTTP adapters, with generated RSA-signed
tokens and owned WordPress transport/clock stubs: valid legacy reply, valid
receipt, just-expired ID, just-expired access, ID expiry during identity I/O,
access expiry during admission I/O, receipt expiry during admission I/O, and
backward clock. The two just-expired cases also require no identity/admission
request. No real WordPress database or provider is contacted.

**Local native PHP execution: NOT RUN.** This environment has no PHP executable;
no passing PHP result or original runtime failure is invented. Exact-source
hosted PHP8.3/8.4/8.5 Composer tests, static analysis, coding rules and existing
integration/HTTPS jobs remain required before acceptance. Node syntax checks
for both changed consumer files and `git diff --check` pass. No dependency,
lockfile, migration, cookie policy, native JWT decoder tolerance or hosted test
gate was changed. No WordPress site, user, mapping, role, order or setting was
touched.

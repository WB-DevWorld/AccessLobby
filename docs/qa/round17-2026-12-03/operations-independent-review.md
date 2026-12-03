# Independent publication and request-client fence review — 3 December 2026

Reviewer: round17 operations lane. Read-only source review used the coordinator's
checkout, with preserved publication correction
`ca45e2a0c72fd2c30b7dad7d930006d071687c68` and client-fence extraction
`47c29e0c1124d76c0df7b1967f5b0a55ee7f2314`.

## Published-image response handling

No scoped blocker found. `read_http_body` refuses duplicate critical headers,
unsupported content/transfer encoding, combined transfer/content-length framing,
oversized responses and incomplete declared or chunked bodies before parsing
publication metadata or ZIP contents. Complete length, chunked and close-delimited
bodies retain their supported behavior. The focused tests use actual stdlib
HTTPResponse wire parsing. API credentials remain absent from the separate
approved storage request; redirect budgets, source/attempt/job checks, artifact
size/hash/layout and immutable image qualification remain unchanged.

Executed independently:
`python3 -m unittest discover -s infra/scripts -p test_published_container_image_audit.py -v`:
**47 pass**. This verifies source fixtures; actual hosted publication acceptance
requires its own exact-source result.

## Shared client authentication fence

No scoped blocker found in the extraction. `lockRequestAuthentication` still
performs the verified calling-client fence before the person and provider-link
locks, retaining active person, current cutoff, matching link, revoked SID and
completion-expiry checks. The extracted helper retains validation of the actor's
issuer, subject, client, optional SID and positive unexpired bearer deadline.
Its additional deadline check after the client-row lock wait fails expired work
before later person/domain locking.

Existing registry status/trust precedence and the already-verified legacy
allowlist behavior for an absent registry row are preserved. The exported
`lockRequestClientAuthentication` checks the calling client only; stores using
it must retain their current person/session/domain authorization and final
completion checks. It does not confer person or resource authority, add a new
allowlist, or replace the full wrapper. This finite review does not independently
establish PostgreSQL concurrency or installed-host acceptance for new callers.

Observed worker active interval: `2026-12-03T00:27:46Z` through
`2026-12-03T00:28:44Z`, 58 seconds. It overlaps coordinator work and must not be added
again as project union time. No runtime, host, credential, mail, provider,
schedule or production state changed.

# Independent reference consumer

The optional **Enben Notes** mode is a small disposable app for testing protected access: one account saves a private note; another account cannot read, change or delete it. Set `NOTES_ENABLED=true` and `APP_ENTRY_REQUIRED=true` for an activated registry client. `/notes` checks live app admission on every view and mutation, then checks the peer-local account as the note owner. No person-ID environment grant is needed. The existing reference-app mode remains the default. Notes, links and sessions disappear when the process restarts. Follow the [Enben staging steps](../../docs/runbooks/enben-notes-staging.md) for the approved hostname.

This runnable Node example implements the language-neutral [consumer contract](../../docs/integration-contract-v0.1.md) without importing AccessLobby source. It demonstrates joining from a peer, explicit existing-account linking, code + PKCE, issuer/JWKS/token checks, negotiated `/v1/me` session receipts, local or shared sign-out, signed backchannel session invalidation, and a local resource denial. Sessions and account links are **in memory**; it is not a production application or proof of named peer adoption.

For the current receipt-enabled API, use the [consumer onboarding process](../../docs/consumer-onboarding.md) to obtain an active reviewed first-party registry client with exact callback, logout and backchannel URLs and current app admission. The API allowlist alone does not grant receipt issuance. A local development registration uses callback `http://localhost:4000/callback`, logout `http://localhost:4000/`, and backchannel logout `http://localhost:4000/backchannel-logout`. Then run:

```sh
CONSUMER_ORIGIN=http://localhost:4000 \
OIDC_ISSUER=http://localhost:8080/realms/accesslobby-first-party \
OIDC_CLIENT_ID=reference-consumer \
ACCESSLOBBY_API_URL=http://localhost:3001 \
APP_ENTRY_REQUIRED=true \
pnpm --filter @accesslobby/reference-consumer start
```

Visit `http://localhost:4000`. **Join as new** starts registration with `prompt=create` and creates a distinct peer-local ID after the realm permits the callback and AccessLobby resolves the identity. If `IAM_VERIFY_EMAIL` is enabled, the realm must complete email verification before that callback; the current staging setting must be checked rather than inferred from a rendered form. Returning users sign in through `/login`. For the simulated old account, set `LEGACY_TEST_USERNAME` and `LEGACY_TEST_PASSWORD_SCRYPT` (format `salt:base64url(scrypt(password,salt,32))`) outside Git. Sign into the old peer account, then choose **Connect your existing account**. The callback must prove both the live old account session and a valid AccessLobby identity before binding the old local ID. This fixture has a single sample old account and is not a reusable password system.

`/private` returns 403 until the AccessLobby person ID is explicitly placed in `GRANTED_PERSON_IDS` and the example is restarted. The grant fixture demonstrates application-owned authorization; a real consumer persists accounts, links, audit records and permissions with uniqueness constraints, rate limits its old login, and retains sessions across restarts. All in-memory state here disappears on restart. In-memory sign-in flows, sessions, pending account setups and older-login stores are capped (oldest entry evicted first) and swept of expired entries every minute, so anonymous `/login` traffic cannot grow memory without limit. Issuer discovery metadata is reused for `OIDC_DISCOVERY_CACHE_SECONDS` (default 300, `0` disables) and one JWKS key set is kept per issuer key URL; jose refreshes keys on rotation. `CONSUMER_ORIGIN` is normalised to its exact origin, so a trailing `/` cannot produce a `//callback` redirect URI; a path, query, fragment or credentials are rejected at startup. `PORT` controls the internal HTTP listener (default `4000`) independently of `CONSUMER_ORIGIN`, which must be the browser-visible origin. Register distinct exact HTTPS URIs and deploy it separately to test a real staging/production issuer. For the Dokploy staging deployment, follow the [reference consumer runbook](../../docs/runbooks/reference-consumer-staging.md).

For an **activated first-party registry client**, set `APP_ENTRY_REQUIRED=true` to check the self-scoped `/v1/application-entry` contract after token validation, before requesting a receipt, again before local account creation and at Join, and on every `/private` request. At sign-in, a 403 shows the access page described below; an entry check that cannot be completed denies with 503. The application owner manages individual entry grants in AccessLobby's Developer tools; activation and platform operator roles grant no individual entry. A pilot without a registry row leaves it unset: `/v1/application-entry` answers `403 application_unavailable` for a client that has no registry row, so the flag stays opt-in (default `false`) rather than always on. An admitted callback still requests its receipt. A current API's issuance denial never triggers an unnegotiated retry; it is shown as an access refusal whether or not the flag is set (see below). This opt-in does not replace peer-owned resource roles: `GRANTED_PERSON_IDS` is a disposable test fixture only, and a production peer should use its own durable authorization model. Direct entry checks do not delete a local session; a confirmed receipt denial removes its matching session as described below. Access tokens remain in server memory and are not refreshed in this example.

After a linked sign-in, the account screen can display the person's current active organization memberships from the self-scoped `/v1/my-organizations` contract. Selecting one changes only this reference app's server-side display context. `/private` still requires `GRANTED_PERSON_IDS`; when an organization is selected, it also rechecks live membership and denies a removed/suspended selection or an unavailable check. The validated API access token is held only in server memory, never the cookie or logs, and is not refreshed. Negotiated sessions end by signed token/receipt expiry. Older sessions without receipts retain their local expiry and can use personal context after the access token expires, while organization checks require a fresh sign-in. Organization names are self-asserted and broad AccessLobby roles do not imply this app's permissions.

Every successful code + PKCE callback sends `x-accesslobby-session-receipt: 1` on its authenticated `GET /v1/me`. A present optional receipt must have the expected contract, a 43-character capability, future integer expiry no later than the validated access token or one hour, a positive check interval at most 30 seconds and outage grace at most 90 seconds (at least the interval). Receipt-backed sessions require the same nonempty signed `sid` in ID and access tokens and expire no later than either signed token or the receipt. The capability stays in private fields in server memory; cookies contain only random local keys. It is never rendered, logged, sent in a URL or stored in the browser. This demonstration does not persist receipts across restarts.

Authenticated requests and pending account setup check due receipts with bodyless `POST /v1/peer-sessions/status`, `Authorization: PeerSession CAPABILITY` and the registered `x-accesslobby-client-id`. Standard checks occur every 30 seconds, coalesce concurrent requests, allow no redirect, bound each request to 3 seconds and each reply to 4096 bytes. Failed standard checks retry at most once per 15 seconds. Shorter valid advertised intervals/grace can tighten these bounds; retry spacing is no longer than that shorter interval. An outage or invalid status response permits at most 90 seconds from the last successful validation, including time spent waiting for the service. After grace, authenticated access returns 503 while the local session and cookie remain available for recovery until their existing expiry. A successful later check can resume that same still-valid session; it does not renew expiry.

A valid `active:false` or `401 invalid_peer_session` response removes only the captured matching local session and returns 401. An old response cannot remove a fresh session, recreate a deleted session or overwrite a newer browser cookie. Fresh OIDC authentication obtains a separate receipt; retrying an ended local cookie or setup form cannot revive the old one. Membership checks, explicit account linking, peer-local grants, note ownership and both sign-out choices remain independent. This is bounded request-time reconciliation of recorded sessions, not immediate push invalidation or an all-devices logout guarantee.

The five-minute account-choice cookie is backed by a separate server-side setup deadline, capped by authentication expiry and checked again after awaited receipt/admission work. Replaying a copied setup cookie after that deadline cannot create a local account. Completing an explicit choice within the window retains the independently bounded app-session lifetime; the setup window does not become that session's expiry.

App admission is rechecked after a note form finishes arriving and after a protected page's selected-membership lookup, before saving or rendering. A verified matching backchannel logout also stops a callback that has not published its local session or pending account yet. That refusal returns 401 without changing a browser cookie; unrelated or replayed events do not stop the callback, and a fresh sign-in remains possible. Logout replay records last through the signed token's complete acceptance window, including clock tolerance and whole-second rounding.

Only an absent `peerSession` property selects the older API/session policy: bounded local expiry and signed backchannel logout until fresh authentication. A malformed present property fails sign-in before local account/session creation. API errors do not select legacy behavior. Older or unobserved sessions therefore do not acquire the receipt reconciliation guarantee retroactively.

Token exchange, identity resolution, app admission, membership reads and the shared-session ending marker refuse HTTP redirects. Matching unsigned response contracts at a redirected origin never establish the pinned API's identity, admission or membership facts. A configured endpoint cannot forward the code/verifier or obtain its acknowledgement from a different endpoint by redirect. Sign-out removes only the captured server-side session/setup/flow handles; its response sends no cookie deletion that could erase a newer concurrent sign-in. A callback already in progress for that same flow is cancelled, while independent fresh flows and sessions remain usable. A browser may retain an unusable old cookie until it expires or the next sign-in replaces it; that cookie cannot revive its removed server-side session.

Run `pnpm --filter @accesslobby/reference-consumer test` for deterministic clock/concurrency cases and HTTP callback, timeout, grace, expiry and existing authorization/logout regressions. The HTTP unit fixture uses its own disposable signed OIDC/API server and shorter valid advertised bounds; it does not establish live IAM, current API/database or staging acceptance. Those require the separate joined integration and operator qualification.

Explicit existing-account linking binds the exact older-app session captured when Connect is submitted. Its Code+PKCE request uses `prompt=login` and `max_age=0`; the signed ID-token `auth_time` must be within that linking flow, allowing the existing five-second clock tolerance. A replacement older-app session cannot finish the original link. Ordinary linked sign-in retains SSO without this linking-only fresh-authentication requirement. Present signed ID/access issue times cannot be more than five seconds in the future; older access-token profiles without `iat` remain compatible where the API permits them.

## Sign-in refusals

The callback classifies every failure by cause before anything is stored. No
refusal creates a pending account, local account, session or cookie, and none
retries identity without a receipt. Each one writes one `consumer.failure`
record and shows its request ID as the page's **Reference**.

| Cause | Examples (exact API `status error`) | Response |
| --- | --- | --- |
| Person may not enter this app | `403 application_entry_denied`, `403 application_unavailable`, `403 identity_suspended`, `401 invalid_peer_session` (receipt refused), `401 unauthorized` from `/v1/me` | **403** "You don't have access to this app yet", with what to do next and an optional link to `ACCESSLOBBY_APPS_URL` |
| Sign-in ended before completion | `401 session_ended`, `401 missing_session`, expiry during the callback, matching backchannel logout | **401** "Sign-in session ended" |
| Limit reached | `429 session_receipt_limit` (64 live receipts for this browser session and app), `429 request_budget_exceeded` | **429**, forwarding a valid `Retry-After` |
| Bad or reused callback | state/flow mismatch, issuer `error=` parameter, token endpoint 4xx (for example `invalid_grant`), ID/access token failing local validation, linking without fresh authentication | **400** "We could not complete sign-in" |
| App setup mismatch | issuer metadata mismatch, `invalid_client`/`unauthorized_client`, incomplete token response, `400 session_receipt_unavailable` or a receipt with no access-token `sid`, any other unexpected 4xx | **500** "This app's sign-in setup needs attention" |
| Required entry check not completed | `APP_ENTRY_REQUIRED=true` and `/v1/application-entry` unavailable | **503** "App entry check unavailable" |
| Outage | network error, timeout, 5xx, redirect, malformed contract or receipt | **502** "The sign-in service is temporarily unavailable" |

When `/v1/me` refuses the receipt (`401 invalid_peer_session`), the consumer makes
one self-scoped `/v1/application-entry` read to name the cause
(`application_entry_denied`, `application_unavailable`, `identity_suspended` or
`session_ended`). That read grants nothing; if it is admitted or unavailable the
reason stays `receipt_refused`. The consumer forwards its request ID as
`x-request-id` on `/v1/me` and `/v1/application-entry`, so the API's own records use
the same ID. Peer apps should copy [`sign-in-failures.mjs`](sign-in-failures.mjs)
rather than turn every callback exception into an outage page.

Ordinary signed-in pages keep their existing checks: an entry 403 shows "Entry to
this app is unavailable", an entry 401 asks the person to sign in again, and an
unconfirmed check returns 503.

## Diagnosing a sign-in failure

1. Note the **Reference** on the page, or the response's `x-request-id`.
2. Find the `consumer.failure` record with that `requestId` in the consumer's own
   logs. It contains only fixed labels: `callbackStage` (state validation,
   discovery, token exchange, ID/access-token validation, entry preflight,
   identity resolution, receipt validation, entry completion, authentication
   completion), `outcome`, `reason`, `status`, and `upstreamError` only when the
   upstream code is on a fixed list. It never contains endpoints, callback
   fields, identities, tokens, response bodies or exception messages.
3. Read the matching `consumer.request` record for the final status and duration,
   and search the API's logs for the same request ID.
4. Act on the outcome: `access_denied` with `application_entry_denied` means the
   app owner must grant this person entry; `application_unavailable` or
   `api_token_rejected` means the client has no active first-party registry row
   (not activated, suspended or only legacy-allowlisted); `configuration` means
   the consumer's issuer, client or IAM token settings need correcting;
   `unavailable` means a dependency outage. A 502 with **no** matching
   `consumer.failure` record came from a proxy, an older image or a crash, not
   from this classification.

An image built before this change shows every uncaught callback failure as the
generic 502. Its `consumer.failure` record, if present, has `callbackStage` but no
`outcome` or `reason`. This source change does not explain an earlier deployed
callback and does not authorize a new login, code replay or activation.

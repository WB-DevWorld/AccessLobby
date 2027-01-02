# Connect a peer app to AccessLobby

This is the quick start for developers of peer apps: separate applications that let people sign in with AccessLobby. Read it from start to finish once, then use the [error catalogue](errors.md) and the [OpenAPI description](openapi.json) as references.

The authoritative contract is still [integration contract v0.1](../integration-contract-v0.1.md). This kit reorganises its peer-facing parts and checks them against the API source. If the two disagree, the source code and the contract win. Please report the difference.

## What works today and what does not

The short public version of this guide is at `/developers` on the AccessLobby website ([DEV-001](../handoff/decisions/DEV-001.md)). This longer one is for people who work on the contract. Rechecked against main `8ce2eb8` on 22 December 2026.

| Item | State |
| --- | --- |
| Sign-in, `/v1/me`, application entry, memberships (v0.1 and opt-in v0.2), session receipts, shared sign-out marker | **On main.** Provisional contract v0.1. |
| Services and AI agents with their own key, passes for one app, and questions about people who are away | **On main** ([MID-002](../handoff/decisions/MID-002.md), [MID-003](../handoff/decisions/MID-003.md), [STD-001](../handoff/decisions/STD-001.md)). Section 17. |
| Access tokens last 15 minutes | **On main** (PR #150). |
| Sessions that follow the AccessLobby sign-in for up to 12 hours (receipt v0.2) | **Opt-in with header value `2`** ([SES-008](../handoff/decisions/SES-008.md)). Section 10 says how. |
| Per-app session length | **Not built.** [ADR 022](../adr/022-session-following-receipts.md) is accepted in part; [ADR 025](../adr/025-long-sessions-per-app-length-and-step-up.md) is proposed. |
| External (third-party) publishers | **Not open.** See [Register your app](#1-register-your-app). |
| More than one account in a browser | **Not built.** [ADR 027](../adr/027-more-than-one-account-in-a-browser.md). The rules in [section 13](#13-when-a-different-person-signs-in) apply today. |
| [Versioning policy](#versioning-policy-proposed) | **Proposed.** Not yet agreed by the owner. |
| [Moderation](moderation.md) | **Owner decisions of 12 December 2026 apply to every app.** Of the contracts in [ADR 024](../adr/024-moderation-boundary.md), standing is on main; referral and verification results are not. |

## What AccessLobby gives you and what stays with you

AccessLobby gives your app:

- **Sign-in.** It uses standard OpenID Connect (OIDC). AccessLobby runs the issuer; today the engine is Keycloak. You integrate through the protocol and the versioned API only, never Keycloak's database or admin API.
- **A durable person ID.** `GET /v1/me` returns `person.id`, an opaque UUID that stays the same for the same human. It is not the token `sub` and not the email address.
- **Admission (application entry).** `GET /v1/application-entry` says whether this person may enter your app at all. This is broad entry, not a role.
- **Session receipts.** These are optional. They let your server check every 30 seconds whether the person's AccessLobby session is still valid. They also tell you when the person was suspended, had their entry revoked or signed out elsewhere.
- **Shared sign-out.** RP-initiated logout and signed backchannel logout.

Your app keeps:

- **Local accounts and profiles.** You create them and own them.
- **Permissions.** Roles, staff/customer rules, subscriptions and resource checks stay in your app. Signing in with AccessLobby never grants access to your resources.
- **Your data.** Never share a database with AccessLobby or with another peer.
- **Your session.** You set its own secure cookie and expiry, within the limits below.

Store one mapping per linked account: `(issuer, sub, person.id, your local user ID)`. Make it unique on both sides and audit every change.

## 1. Register your app

**Today only first-party apps can register.** First-party means the app is operated by the AccessLobby owner's organisation. **External publishers are not open yet.** `/v1/me` returns the same universal person ID to every app. The privacy and consent profile for outside publishers is still an [open decision](../external-app-contract-decision.md). Do not ask for an external app to be activated through this path.

The first-party path, from [consumer onboarding](../consumer-onboarding.md):

1. **Request.** Sign in to AccessLobby and open **Developer tools** (`/apps`). Enter the following:
   - **Client ID.** Lowercase letters, digits, `_` or `-`, at most 80 characters. `accesslobby-web` and `accesslobby-api` are reserved.
   - **Exact callback URL** and **exact sign-out return URL**, on the same origin.
   - **Backchannel logout URL** (optional), on the same origin. Add it only once your endpoint already verifies logout tokens.
   - **Visibility:** `discoverable` or `hidden`.
   - **Admission:** `authenticated_open` (every active signed-in person may enter) or `grant_required` (only people the owner grants).

   Each person can have at most ten pending requests.
2. **Prove the domain.** Publish the exact DNS TXT record shown, at `_accesslobby-verify.<callback hostname>` with value `accesslobby-verify=<challenge>`. Then select **Verify DNS record**. The callback must be a public HTTPS hostname. A missing record gives 409 `origin_proof_missing`. A DNS outage gives 503.
3. **Review.** An independent reviewer classifies the publisher as first party. DNS control alone proves the hostname, not who the publisher is.
4. **Activation.** An operator starts activation in the console. A private worker rechecks DNS, creates or verifies the OIDC client, and reads back the exact URLs, PKCE and API audience before it activates the app ([ADR 034](../adr/034-activation-from-the-operator-console.md)).

**URL rules.** These are enforced in `exactApplicationUrl`, `apps/api/src/applications.ts`. Use HTTPS. Plain HTTP is accepted only for `localhost` and `127.0.0.1` during development. Do not use a fragment, credentials, `*` or a query string. WordPress uses its own fixed query profile, see [ADR 010](../adr/010-wordpress-registration-and-session-receipts.md). Write each URL in canonical form, so a bare origin needs its trailing `/`. Send exactly the registered callback URL at sign-in.

One AccessLobby realm serves each environment. Registering an app never creates a new realm ([ADR 008](../adr/008-realm-boundaries-and-automation.md)). Staging and production need separate registrations.

## 2. Sign people in

Use **Authorization Code with PKCE S256**, keeping token exchange on your server.

1. Pin the exact issuer URL and your client ID. Fetch `${OIDC_ISSUER}/.well-known/openid-configuration`. Reject it if `issuer` differs, or if the authorization, token, JWKS or end-session endpoints are on another origin.
2. Send `response_type=code`, the exact `redirect_uri`, `scope=openid profile email`, an unpredictable `state`, a `nonce` and `code_challenge` with `code_challenge_method=S256`.
3. For a **Join** button, add `prompt=create` so new people register first.
4. At the callback, check `state` and exchange the code with the verifier. Refuse redirects on server-to-server calls.

## 3. Validate the tokens

Validate both tokens with the issuer's JWKS before you use any claim. Refresh cached keys when they rotate. Never authorize from an unverified JWT.

| Check | ID token | Access token (what the API also enforces) |
| --- | --- | --- |
| Signature | RS256 only | RS256 only (`auth.ts:23-26`) |
| `iss` | Exactly your pinned issuer | Exactly the issuer (`auth.ts:24`, `:40`) |
| Audience | Your client ID only | Must include `accesslobby-api` (`auth.ts:24`) |
| `azp` | If present, your client ID | Must be your client ID. The API accepts it only if your app is active and first party in the registry, or on the legacy allowlist when no registry row exists (`auth.ts:27-41`, `applications.ts:113-120`). |
| `exp` | Required, in the future | Required positive integer (`auth.ts:25`, `:42`) |
| `iat` | Not more than 5 s in the future | If present: integer, not negative, not more than 5 s in the future (`auth.ts:43-44`) |
| `nonce` | Equals the value you sent | Not used |
| `sub` | Non-empty; same as the access token's | Non-empty (`auth.ts:39`) |
| `sid` | Required if you use receipts | If present, a non-empty string. Required for receipts (`auth.ts:45`, `peer-sessions.ts:22`). |

Clock tolerance is 5 seconds. A person who was suspended and later re-enabled has a cutoff. Tokens issued before it get 401 `session_ended` (`identity.ts:12-16`).

## 4. Find out who the person is: `GET /v1/me`

Call it from your server with the access token.

```http
GET /v1/me
Authorization: Bearer <access token>
x-request-id: optional-safe-id-1   (letters, digits, _ or -, up to 80)
```

```json
{ "contract": "accesslobby.identity.v0.1",
  "person": { "id": "3f0c…-uuid", "status": "active" },
  "requestId": "optional-safe-id-1" }
```

Check `contract`, `person.id` and `status` before you trust the response. The first valid sign-in by a subject creates the person. Later calls return the same ID.

**With a session receipt (recommended).** Add `x-accesslobby-session-receipt: 1`. (`2` asks for the longer receipt in [section 10](#10-session-length); any other value is ignored.) The response then also contains:

```json
"peerSession": { "contract": "accesslobby.peer-session.v0.1",
  "receipt": "<43 characters, A-Z a-z 0-9 _ ->", "expiresAt": 1765450000,
  "checkAfterSeconds": 30, "offlineGraceSeconds": 90 }
```

Refuse the sign-in if `peerSession` is present but malformed. Use the reference consumer's `negotiatePeerSession` in `examples/reference-consumer/peer-sessions.mjs` as the model:

- The receipt matches `^[A-Za-z0-9_-]{43}$`.
- `expiresAt` is a future integer that is no later than the access token's `exp` and no more than one hour away.
- `checkAfterSeconds` is between 1 and 30.
- `offlineGraceSeconds` is at least the check interval and at most 90.
- The ID and access tokens carry the same non-empty `sid`.

Treat only a genuinely **absent** `peerSession` as an older API. Never retry without the header to get around a refusal.

The receipt is a secret capability. Keep it on your server only. Do not put it in cookies, browser storage, URLs, HTML or logs.

Before it issues a receipt, the API checks application entry. A person without entry, or an app with no active registry row, gets 401 `invalid_peer_session` here. There can be at most 64 live receipts per browser session per app; beyond that you get 429 `session_receipt_limit`. See the [catalogue](errors.md#get-v1me).

## 5. Check entry: `GET /v1/application-entry`

Call it with the same access token. Do this at sign-in, before you create a local account, and again before sensitive actions.

```json
{ "contract": "accesslobby.app-entry.v0.1", "applicationId": "uuid",
  "clientId": "your-client-id", "admitted": true, "requestId": "…" }
```

The API works out the app from the token's `azp`. You cannot ask about another app or person. Check that `clientId` is yours and `admitted` is `true`.

- 403 `application_entry_denied`: the person has no current grant.
- 403 `application_unavailable`: your client has no active first-party registry row.
- 403 `application_signup_closed`: your app's sign-up is closed and this person has never entered it. Existing members still get `admitted: true` (ADR 033). An app that requires entry grants answers `application_entry_denied` instead, and a current grant still admits. Your owner opens and closes sign-up on `/apps/manage/<id>`.

A 200 means broad entry only. Still run your own permission checks. Revoking a grant does not end a local session you never recheck, so recheck it.

## 6. Keep the session honest: receipt status every 30 seconds

When a receipt's check is due, call:

```http
POST /v1/peer-sessions/status
Authorization: PeerSession <receipt>
x-accesslobby-client-id: <your client ID>
(no body)
```

The response is `{ "contract": "accesslobby.peer-session.v0.1", "active": true|false, "expiresAt": …, "checkAfterSeconds": 30, "requestId": "…" }`.

| Result | What to do |
| --- | --- |
| 200 `active: true` | Continue. Keep your expiry: the reply may shorten it but never extends it. |
| 200 `active: false`, or 401 `invalid_peer_session` | Delete **that** local session and sign the person out of your app. Causes include sign-out elsewhere, suspension, entry revoked, app suspended or the receipt expired. |
| Timeout, 5xx, 429 or an invalid reply | Keep serving for **less than 90 seconds** since the last successful check. Count time spent waiting. After that, refuse authenticated requests (the reference consumer returns 503). Keep the cookie so a later successful check can resume the same session, which still cannot pass its expiry. If the clock moves backwards, treat it as unavailable. |

Check only when the person makes a request and a check is due; do not poll in the background. Send one check at a time per session and bound each request: the reference consumer uses 3 seconds and 4 KiB. Retry a failed check at most once every 15 seconds. The WordPress plugin follows the same rules.

The public page `/developers/outages` collects what an app does while AccessLobby is unavailable, not only for sessions ([source](../../apps/web/app/developers/outages/page.tsx)).

`POST /v1/peer-sessions/end`, with the same headers, durably ends that browser sign-in session (its `sid`) for every participating app. It returns `{ "active": false, "ended": true }`. A retry with the same receipt is safe.

## 7. Sign-out

Offer two choices at every sign-out button ([ADR 005](../adr/005-peer-join-link-and-logout-choice.md)):

- **This app only.** Clear your local session. The AccessLobby sign-in stays, so the person can come back without typing a password.
- **AccessLobby and connected apps.** Clear your local session and record the ending first:
  - with a stored access token, call `POST /v1/session/end` (bearer, no body), which returns `accesslobby.browser-session.v0.1`, `ended: true`;
  - with only a receipt, call `POST /v1/peer-sessions/end`.

  Then redirect to the issuer's `end_session_endpoint` with `client_id` and your registered `post_logout_redirect_uri`.

"All connected apps" means this browser's sign-in session. It does not mean all devices.

**Backchannel logout.** This is the issuer calling your server, not the other way round. If you registered a backchannel URL, the issuer POSTs `application/x-www-form-urlencoded` with a `logout_token`. Before you end any session, verify all of these (`examples/reference-consumer/logout.mjs`):

- The token is RS256, signed by the issuer's JWKS, with `iss` equal to your issuer.
- `aud` is your client ID.
- `iat` is no more than 5 minutes old, with 5 s tolerance.
- `events` has exactly one entry, `http://schemas.openid.net/event/backchannel-logout`, whose value is an empty object.
- `jti` is present. Remember it until the token could no longer validate, and reject a replay.
- There is no `nonce`.
- There is a `sid` and/or `sub`. When both are present, end only sessions that match both.

Reply 200 when it is accepted, 400 when it is invalid or replayed, and 415 for other content types. An invalid, replayed or unrelated token must never clear sessions.

AccessLobby's own `POST /v1/backchannel-logout` accepts tokens for its web portal only. Peers must not call it.

Delivery to an offline peer is not guaranteed. Receipts and short sessions cover that gap.

## 8. Linking existing accounts

- **Never link or merge by email.** Email is a changeable attribute. Matching emails prove nothing.
- **New person (Join).** Sign in with `prompt=create`. Create the local account only after token checks, `/v1/me` and the entry check succeed.
- **Existing local account (Connect AccessLobby).** Require **two proofs in one short flow**: the person's live session in your old sign-in, and a fresh AccessLobby sign-in. The reference consumer sends `prompt=login` and `max_age=0`, and checks that `auth_time` falls within the flow. At the callback, recheck that the old session is the same one, then bind atomically.
- Unique constraints on both `(issuer, sub)` and your local user ID must reject a second link. Conflicts stop for manual recovery with an audit trail.
- Keep your old sign-in working until your real users have a safe way to link.

The public page `/developers/moving` on the AccessLobby website has the whole plan: the table, the steps, asking everyone, retiring the old sign-in and what to do when something goes wrong. The code kits in `packages/` have the connecting step from their next versions, Node.js 0.4 and PHP and Python 0.2 ([DEV-010](../handoff/decisions/DEV-010.md)) ([source](../../apps/web/app/developers/moving/page.tsx)).

## 9. Show refusals to people

> The classifier is `examples/reference-consumer/sign-in-failures.mjs` (PR #148, on main). The table below follows it.

| API reply | Show | HTTP status your app returns |
| --- | --- | --- |
| 403 `application_entry_denied`, 403 `application_unavailable`, 403 `identity_suspended`, 401 `invalid_peer_session` (at sign-in), 401 `unauthorized` | "You don't have access to this app yet". Tell the person to ask the app owner, or that their account is not active. No local account was created. | 403 |
| 401 `session_ended`, 401 `missing_session` | "Sign-in session ended" and a **Sign in** button. If a new sign-in gets `session_ended` straight away, send `prompt=login` on the next attempt: the browser still holds a sign-in that AccessLobby ended, and a plain retry returns the same one | 401 |
| 429 `request_budget_exceeded`, 429 `session_receipt_limit` | "Please wait before trying again" (for the receipt limit, suggest closing other tabs); respect `Retry-After` | 429 |
| 400 `session_receipt_unavailable`, unknown 4xx | "This app's sign-in setup needs attention" plus the request ID; this is your bug, not the person's | 500 |
| 5xx, timeout, malformed reply | "The sign-in service is temporarily unavailable" | 502 (503 if only the entry check failed) |

Show the `x-request-id` as a reference. Never show tokens, upstream text or URLs. **Never treat an unknown code as a permission decision.**

## 10. Session length

**With receipt v0.1 (header value `1`).** Your session must end no later than all of the following:

- the access token's `exp`
- the ID token's `exp`
- the receipt's `expiresAt`, which is at most `min(now + 1 hour, access token exp)`

The realm issues 15-minute access tokens, so a receipt-backed session lasts about 15 minutes.

**With receipt v0.2 (header value `2`).** The receipt follows the person's AccessLobby sign-in instead of the token ([SES-008](../handoff/decisions/SES-008.md)). First check that `GET /v1/consumer-capabilities` lists `accesslobby.peer-session.v0.2` in `peerSessionVersions`. An older API ignores the value and answers without a receipt.

```json
"peerSession": { "contract": "accesslobby.peer-session.v0.2",
  "receipt": "<43 characters>", "expiresAt": 1765490000, "idleExpiresAt": 1765457200,
  "idleTimeoutSeconds": 7200, "checkAfterSeconds": 30, "offlineGraceSeconds": 90 }
```

- `expiresAt` is the latest end: 12 hours after the person signed in. For someone who chose to stay signed in on the device, it is 12 hours after you got the receipt. It never moves later. Your session may last this long; ignore the ID and access token `exp` after sign-in.
- `idleExpiresAt` is when the session ends without a visit: 2 hours. Store it. Each status answer returns the new value.
- Check the status every 30 seconds as in section 6. That check is what makes the longer session safe: sign-out, suspension and lost entry still end it within about two minutes. **Do not use v0.2 without it.**
- For requests the page makes by itself (a polling timer, an autosave), send `x-accesslobby-session-activity: background`. The check works the same but does not count as a visit, so an abandoned tab still ends.
- Refuse a receipt whose `expiresAt` is more than 12 hours away, or whose `idleExpiresAt` is missing, later than `expiresAt` or more than 2 hours away. Allow a minute for clocks.

The WordPress plugin uses v0.2. AccessLobby's own website, the reference consumer and the code kits still use v0.1.

**Later.** [ADR 025](../adr/025-long-sessions-per-app-length-and-step-up.md) (proposed) would let each app choose a shorter length.

**What to do now:**

- Use receipts.
- Cap your session as described above.
- When the session ends, send the person through normal sign-in. While their AccessLobby sign-in is still alive, they are normally not asked for a password again.
- People can tick "Keep me signed in on this device for 30 days" on AccessLobby's sign-in page. Their AccessLobby sign-in then survives closing the browser. Your app is not told, so never promise 30 days yourself; send the person through normal sign-in, or check quietly with `prompt=none`.
- Do not add refresh tokens, longer token overrides or browser-side tokens on your own. A reviewed server-side app may renew sign-ins under the [refresh token rules](../integration-contract-v0.1.md#refresh-tokens).
- Write your session code so the expiry comes from the receipt, which will make v0.2 a small change.

### Email not verified

AccessLobby does not refuse an unverified person at `/v1/me` or `/v1/application-entry`. If your app needs a proven address, check the validated ID token for `email_verified === true` ([ADR 028](../adr/028-verified-email-for-open-sign-up.md)). When it is not true:

- Create no local account and no session.
- Say the actual reason: "Verify your AccessLobby email to continue." Do not show a generic "sign-in failed" or "no access" page.
- Link to `/verify-email` on the AccessLobby web origin for the same environment. The page works signed out. Add no parameters.
- Offer "Sign in again". The claim changes only in a new sign-in. Never replay the old callback.

A person who registers from your Join button may need several minutes to open the email. Keep that pending sign-in for 30 minutes. If it has expired when they return, start a new sign-in instead of showing an error. Do not send Keycloak-specific parameters yourself.

## 11. Optional: organization memberships

`GET /v1/my-organizations` (same bearer) returns `accesslobby.memberships.v0.1` with the person's active memberships: `id`, a self-asserted `name` and a `role` of `owner`, `administrator` or `member`. Use it only to display a context or let the person choose one inside your app. It grants no entry or permission. Recheck the membership before a context-sensitive action, and fail closed if the check is unavailable. Other organization routes (`/v1/contexts`, `/v1/organizations/…`) are for the AccessLobby portal only and return 403 `first_party_only` to peers. If a person is suspended, or an organisation is suspended (`organizationStatus` in v0.2), follow the [moderation guide](moderation.md#2-react-to-accesslobby-signals).

**Organisation type (opt-in v0.2, [ADR 023](../adr/023-organisation-types.md)).** Send `x-accesslobby-memberships-contract: accesslobby.memberships.v0.2` to receive `accesslobby.memberships.v0.2`. Each organization then also carries:

- `organizationStatus`: `active` or `suspended` (`closed` is reserved, not emitted yet). v0.1 leaves suspended organizations out. v0.2 lists them so you can show an honest "suspended" state. Never act for a suspended organization: treat it as no authority, and refuse context-sensitive actions for it. Moderation ownership is proposed in [ADR 024](https://github.com/WB-DevWorld/AccessLobby/pull/160) (proposed moderation boundary, PR #160).
- `organizationType`: `null` (not set) or one of `business`, `sole_proprietor`, `nonprofit`, `educational_institution`, `association`, `cooperative`, `community_organization`, `government_institution`, `project_organization`, `informal_group`. These codes are fixed for v0.2.
- `typeStatus`: `self_described`, `pending`, `verified` or `rejected`. A `null` type is always `self_described`. Today only `self_described` occurs.
- `businessCategory`: `null` or unverified free text of 2–80 characters, such as "Salon".

Without the header, or with `accesslobby.memberships.v0.1`, the response is exactly v0.1. Any other value returns 400 `unsupported_memberships_contract`. Check the `contract` string you asked for. Label a self-described type as such, and say "verified" only for `verified`. Never grant anything because of the type. Supplier, seller and similar roles stay in your app. Only an organization owner can set the type, in the AccessLobby portal; there is no peer write route. The [reference consumer](../../examples/reference-consumer/memberships.mjs) shows the opt-in (`loadMemberships(api, session, fetch, { organizationProfile: true })`).

**One organization the person chose (opt-in v0.3, [ORG-001](../handoff/decisions/ORG-001.md)).** Use this for new work. A person decides which one organization your app sees, or none. Send `x-accesslobby-memberships-contract: accesslobby.memberships.v0.3`. The response has the v0.2 fields for at most one organization, and a `choice`:

| `choice.state` | `organizations` | What to do |
| --- | --- | --- |
| `not_chosen` | empty | If your app needs an organization, show a button that opens `choice.path` |
| `chosen` | the one they picked | Use it. Its `organizationStatus` can be `suspended`: then do not act for it |
| `none` | empty | Respect it. Do not ask again on every visit |
| `ended` | empty | They left the organization or it closed. Offer `choice.path` again |

`choice.path` is a path on the AccessLobby website that signs people in to your app, such as `https://accesslobby.com` + `/apps/connected/your-client-id/organization`. The person must have signed in to your app first, and your app must have called `/v1/me` for them; otherwise the page says that the app is not connected. After saving they return through your reviewed launch link, so your app needs no new callback; read the choice again when they arrive. People can change their choice at any time under Connected apps.

**Someone without an organization creates one on the same page ([ORG-005](../handoff/decisions/ORG-005.md)).** They then decide whether your app may see it, and return to your app.

- To suggest the type, add `?type=` and one of the codes above to `choice.path`, such as `?type=business`. It is only preselected, and an unknown code is ignored.
- You can't send a return address. People return to your launch link, or to your front page if you have none. To show the page they came from, remember it in your own session before you send them.
- "Not now" brings them back with `not_chosen` unchanged. Don't ask again on every visit.

Once a person has chosen, v0.1 and v0.2 also return only that organization, or none. Until then, v0.1 and v0.2 return every membership, as before.

**Accounts that are neither a person nor an AI agent use an organization ([ORG-004](../handoff/decisions/ORG-004.md)).** This is for new accounts and account types; existing ones move over with care. The public page `/developers/organizations` says which type fits, when to ask, in which words, how someone moves over from a personal account, and what an app may call verified ([source](../../apps/web/app/developers/organizations/page.tsx)).

## 12. Conformance checklist

Before you ask for real users, pass these cases against a registered test client. They come from [consumer onboarding](../consumer-onboarding.md#independent-conformance-evidence) and ADR 005. Record the commit, issuer, client ID, API version and result. Leave out tokens and personal data.

- [ ] A valid sign-in creates or uses the local account, and the same `person.id` comes back on the next sign-in.
- [ ] `person.id` stays the same after an email change. A new subject is a separate person.
- [ ] Tampered, expired, wrong-issuer, wrong-audience and wrong-`azp` tokens are rejected.
- [ ] A wrong `state` or `nonce` is rejected, and a callback URL that differs from the registered one is rejected.
- [ ] Join (`prompt=create`) creates a local account only after all checks pass.
- [ ] If your app requires a verified email, an unverified person sees that reason with the `/verify-email` link, and signs in after verifying.
- [ ] After a sign-in whose `amr` is `["pwd"]`, your app offers the two-step reminder (section 16) and never blocks entry on it.
- [ ] Connect requires both proofs; a conflicting link is refused; nothing links by email.
- [ ] A signed-in person without local permission is denied a protected resource.
- [ ] With `grant_required`, a person without a grant is shown the access-needed page and no local account is created.
- [ ] A malformed receipt fails sign-in. `active: false` or 401 `invalid_peer_session` ends only that local session.
- [ ] During an API outage, access continues for less than 90 s and is then refused. The session recovers after a successful check, without extending its expiry.
- [ ] "This app only" sign-out leaves other apps signed in. "All apps" ends the session in a second participating app (by backchannel and/or receipt check), and re-entry works.
- [ ] Invalid, replayed or unrelated logout tokens clear nothing.
- [ ] Each refusal shows the right page (section 9), and an outage never shows as "no access".
- [ ] When a different person signs in on the same browser, the old local session ends and nothing carries over (section 13).

A reference consumer proves interoperability. It does not prove that a named production peer has adopted AccessLobby.

## 13. When a different person signs in

Only **one AccessLobby account is signed in per browser** at a time. The sign-in engine (Keycloak) cannot hold two, and it ignores `prompt=select_account`. A person who wants another account switches at `/accounts` ([ACC-002](../handoff/decisions/ACC-002.md)): AccessLobby signs the current account out of AccessLobby and connected apps in that browser, then signs the other account in. These rules apply today, because the same browser can always be handed to someone else.

1. **Compare on every callback.** If you already have a local session and the callback resolves a different `sub` or `person.id`, end the old local session completely before you create the new one. This includes silent sign-ins.
2. **Never merge.** Do not move carts, drafts, uploads, roles or links between the two people. To offer "keep this cart", ask the new person explicitly.
3. **Expect the old person's ending.** A switch ends the old browser session: back-channel logout for the old `sid` (if you registered one) and `active: false` on the old receipt. Treat both as sign-out. Without a back-channel address your app learns it at its next session check, so for up to 30 seconds it may still show the earlier person.
4. **`login_hint` is only a suggestion.** You may send it, for example to pre-fill the expected email during re-authentication. It never proves who signed in. Always check the returned `sub`.
5. **Do not rely on `prompt=select_account`.** It is ignored today. To let the person choose another account, link to `/accounts?client_id={your client ID}` on the AccessLobby website, for example as "Not you? Switch account". After the switch the person returns to your app's registered entry: the launch link an AccessLobby operator set, otherwise the front page (`/`) of your callback's address, so make sure that address answers. Then start your ordinary sign-in, which completes without another password. Do not add a return address: it is refused.
6. **Re-authentication must return the same person.** If a `max_age` or `acr_values` request returns a different `sub`, cancel the pending action and end the local session.
7. **Other tabs.** A tab still showing the old person must fail its next request cleanly and reload as the new person.
8. **Clear what the browser keeps when the session ends,** not only when the next person signs in. A basket, draft or recent list in a cookie or local storage still shows the first person's choices to whoever uses the browser in between. Keep a signed-in person's basket with their account on your server, remove its copy from the browser at sign-out, and give it back at their next sign-in.

## 14. Legal documents

AccessLobby's own [privacy notice](../legal/privacy-notice.md) and [terms of service](../legal/terms-of-service.md) are drafts awaiting legal review. They cover only what AccessLobby holds. Your app needs its own privacy notice and terms for the data it keeps.

If you show AccessLobby's documents next to your "Sign in with AccessLobby" button, read the links from `GET /v1/legal-links` (anonymous, contract `accesslobby.legal-links.v0.1`, cache for up to 60 seconds). Each document has `url`, `anchorText` and `source`. `source` is `configured` when an AccessLobby operator has linked an externally hosted page, and `default` for AccessLobby's own page. Escape `anchorText`; it is plain text. If the call fails, link to the stable addresses below. The AccessLobby web portal also serves stable addresses, `/legal/privacy` and `/legal/terms`, that show the text or redirect to the linked page.

## 15. Disconnecting, and deleting an account in your app

A person's AccessLobby account belongs to them, not to any one app. They can sign in to many apps with it. There are three separate actions, and each one changes only its own thing ([ADR 032](../adr/032-connected-apps-disconnect-and-app-deletion.md)):

| Action | Where | What changes |
| --- | --- | --- |
| **Disconnect** your app | AccessLobby, at `/apps/connected` | AccessLobby removes every recorded session for your app and this person. Your receipt checks return `401 invalid_peer_session`. Your data stays. |
| **Delete my account** | Your app | Your app removes its own data for this person. AccessLobby and other apps are not changed. |
| Delete the AccessLobby account | AccessLobby, at `/identity#your-data`; an operator completes it | Sessions end and later sign-ins are refused. Your app is not sent a separate deletion notice today. Your data stays until you remove it. |

Rules for your app:

1. **Treat an ended receipt as sign-out.** Whether it was a sign-out, an ended session or a Disconnect, end the local session and keep the local account. AccessLobby does not tell you which one happened.
2. **Delete only your own data.** "Delete my account" in your app must not call AccessLobby to delete, suspend or sign out the person, and must not end other apps' sessions. Point people who want to stop using AccessLobby to their AccessLobby account.
3. **A returning person starts fresh.** After a deletion, the same `person.id` may sign in again. Create a new, empty local account. Never restore deleted data. If your own policy needs to keep a minimum record, for example a moderation ban under [ADR 024](../adr/024-moderation-boundary.md), say so in your privacy notice.
4. **Your own cancellation window is yours.** If you keep data for a time before removing it (Matlao keeps it for 30 days), decide yourself what signing in during that time does. AccessLobby is not involved.
5. **Check receipts.** The owner chose to rely on receipt checks rather than revoking tokens at the sign-in engine (ADR 032, decision 1). An app that never checks its receipt keeps a disconnected person signed in until its own session ends. Section 6 is required, not optional.
6. **Link to the account.** To let people change their name, email or password, or see their connected apps, link to `<AccessLobby web>/identity#account-settings` and `<AccessLobby web>/apps/connected`.
7. **Other devices can be signed out.** A person can use "Sign out other devices" in AccessLobby. The receipts of those browsers return `401 invalid_peer_session`, and renewed tokens get `401 session_ended` from `/v1/me`. Send `prompt=login` to sign in again.
8. **Do not block by `sid` alone.** When the same person types their password again, the new sign-in can have the same `sid` with a later `auth_time`. If you keep your own list of ended sessions, let a later `auth_time` through.
9. **Read `aud` as a string or a list.** An access token for one audience carries `"aud": "accesslobby-api"`, not a list. Tokens carry no roles for your app to use; keep your own permissions.

## 16. Remind people to turn on two-step sign-in

[ADR 035](../adr/035-two-step-sign-in-reminder.md). Your ID token and access token carry the standard `amr` claim (RFC 8176), which lists how the person signed in:

| `amr` | Meaning | What to do |
| --- | --- | --- |
| `["pwd", "otp"]` | Password and an authenticator-app or recovery code | Nothing |
| `["pwd", "hwk"]` | Password and a security key | Nothing |
| `["pwd"]` | Password only: two-step sign-in is off | Show your reminder |
| missing, empty, or anything else | Unknown | Show nothing |

The claim describes the AccessLobby sign-in your app joined, including when the person entered your app through an existing AccessLobby sign-in without typing a password again.

Show the reminder after sign-in, in your own look.

**Turn on two-step sign-in, in the same tab (recommended).** Send the person through your own sign-in request again, with one extra parameter, in the same tab:

```
<issuer>/protocol/openid-connect/auth?client_id=<yours>&response_type=code&scope=openid
  &redirect_uri=<your registered callback>&state=<new>&code_challenge=<new>&code_challenge_method=S256
  &kc_action=CONFIGURE_TOTP
```

- AccessLobby opens straight on the authenticator-app set-up page. If the person's sign-in is older than five minutes it first asks for their password; that is a safety rule for every change of sign-in method and cannot be skipped. Say so before leaving: "AccessLobby will open to set this up, and may ask for your password first."
- When they finish, AccessLobby returns to **your** callback in the same tab with the usual `code` and `state`, plus `kc_action=CONFIGURE_TOTP` and `kc_action_status`: `success`, `cancelled` or `error`. All three come with a `code`, so handle the callback as usual (check `state`, exchange the code). An OAuth `error` parameter instead of a `code` means the request itself was refused.
- Before you start, keep with the `state` everything you need to come back: the page, and the account or organization the person was acting in. Restore it from there, not from the new tokens.
- **Check the person.** The password page has "Not you?", so someone else can finish there. Accept the result only when the new ID token's `sub` equals the `sub` of your current session; otherwise keep your existing session, ignore the status, and say that a different AccessLobby account was used.
- A password check during set-up is a fresh sign-in: the new tokens carry a new `auth_time` (same `sid`). If you ask for a recent sign-in, the new `auth_time` satisfies it, so do not send the person to another check before you read `kc_action_status`.
- On `success`, hide your reminder at once and keep your own mark for this person that it is done. The tokens from that same callback still say `amr: ["pwd"]`, because the sign-in began before set-up; the next full sign-in says `["pwd", "otp"]`. Until then, your mark wins over `amr`. Do not ask the person to sign in again to prove it.
- On `cancelled`, keep the reminder as it was. On `error`, say it did not work and offer to try again.
- `kc_action_status` is not signed. Trust it only on a callback whose `state` you issued, whose code exchange succeeded and whose `sub` matches, and use it only to hide a reminder, never to grant anything.
- For a security key instead of an app, use `kc_action=webauthn-register` ("Use a security key instead"). Recovery codes and passkeys are managed on AccessLobby's own Security page.

Checked on 31 December 2026 against Keycloak 26.8.2 with the AccessLobby realm and theme: app set-up opened without a password inside five minutes and asked for it after the limit; `success`, `cancelled` and `error` (an unknown action) each returned to the app's callback with its `state` and a `code`; after a password check `auth_time` moved to that moment with the same `sid`; "Not you?" let another person finish and return a different `sub`; the same callback's token said `["pwd"]` and the next forced sign-in `["pwd", "otp"]`.

**Fallback.** If you cannot start a sign-in request from the page, link to `/two-step` on the AccessLobby web origin for the same environment (for example `https://staging.accesslobby.com/two-step`), in the same tab. That page works signed out but ends on AccessLobby's Security page, not in your app, and your app learns the result only at the next sign-in, so prefer the request above.

The other parts of the reminder:

- **Remind me later**: hide it in your app for 7 days. Keep that in your app; AccessLobby does not store it for you.
- A short line saying why: two-step sign-in makes it much harder for someone else to get into the account, and every app the person uses with it.
- What works best (ADR 035): greet the person by first name, say that a stolen password is then no longer enough, use a short "Turn on" button, and make "Remind me later" visibly quieter. Every button should leave the reminder. Do not open a new tab: people lose their place and think it failed.

Where the deployment turns them on ([SIC-001](../handoff/decisions/SIC-001.md)), AccessLobby itself may ask for an email code on a new browser, and, after 90 days or 200 sign-ins, require a second step before the person reaches your app. Neither needs anything from you. The email code is not a second step and adds nothing to `amr`. Someone who adds a second step during that sign-in still shows `["pwd"]` until their next full sign-in, so your reminder may appear once more; "Remind me later" covers it.

Never block entry or change permissions because of `amr`. A person who signed in with a passkey may show `["pwd"]`; their password alone still opens the account, so the reminder still applies. Treat any value you do not recognise as "show nothing".

## 17. Services and AI agents

A service or AI agent signs in as itself, never as a person. The public page `/developers/services` shows each request ([source](../../apps/web/app/developers/services/page.tsx)); the rules are in the [integration contract](../integration-contract-v0.1.md#services-and-ai-agents).

## Versioning policy (proposed)

> **Proposed, not yet agreed by the owner.** Items marked *existing* are already in the [contract](../integration-contract-v0.1.md#session-and-logout-choice).

- Every response body carries a `contract` string such as `accesslobby.identity.v0.1`. Check it. Contracts today:
  - `accesslobby.identity.v0.1`
  - `accesslobby.app-entry.v0.1`
  - `accesslobby.memberships.v0.1`, and `accesslobby.memberships.v0.2` (opt-in organisation profile, section 11), and `accesslobby.memberships.v0.3` (opt-in, the one organization the person chose, section 11)
  - `accesslobby.peer-session.v0.1`
  - `accesslobby.browser-session.v0.1`
  - `accesslobby.consumer-capabilities.v0.1`
  - `accesslobby.legal-links.v0.1` (section 14)
- *Existing:* adding optional fields is not a breaking change, so ignore fields you do not know. Changing the meaning of `person.id` or the token audience needs a new contract and an explicit migration.
- Optional features are opt-in through a request header (for example, the receipt header value `1` or `2`). `GET /v1/consumer-capabilities` advertises what the API supports. An older version keeps its exact shape while it is supported.
- Error `error` codes are stable within a contract version. New codes may be added; treat unknown codes as unexpected, never as permission.
- Deprecation: a notice in this folder and in the release notes, an entry in `/v1/consumer-capabilities` while both versions run, and at least one release in which both work before removal. Notice periods are still to be agreed.

## Reference

- [Error catalogue](errors.md), [OpenAPI 3.1 description](openapi.json)
- [Moderation guide](moderation.md): what every app must build and do about moderation and verification
- [Integration contract v0.1](../integration-contract-v0.1.md), [consumer onboarding](../consumer-onboarding.md)
- Worked example: [reference consumer](../../examples/reference-consumer/README.md); WordPress: [connector](../../integrations/wordpress/README.md)
- Decisions: [ADR 005](../adr/005-peer-join-link-and-logout-choice.md) sign-out and linking, [ADR 008](../adr/008-realm-boundaries-and-automation.md) realms and onboarding, [ADR 010](../adr/010-wordpress-registration-and-session-receipts.md) receipts, [ADR 019](../adr/019-operator-round5-and-receipt-clients.md) receipt clients, [ADR 021](../adr/021-own-authentication-policy.md) AccessLobby's own authentication (no social or external identity providers)

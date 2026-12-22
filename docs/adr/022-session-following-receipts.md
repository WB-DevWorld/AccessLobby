# ADR 022 — Sessions that follow the AccessLobby sign-in

Status: **Accepted in part — 11 December 2026.** The owner approved option B (decision 1) and the standard profile of 2 hours idle and 12 hours maximum (decision 2), and separately approved a stop-gap that raises the realm access-token lifespan from 5 to 15 minutes while B is built. Decisions 3–11 remain open; their defaults are recommendations, not agreements. Design record written against main `a610a43`; this record itself changes no code, migration, realm or live setting. Builds on ADR 003, 005, 010, 017, 018 and 019. Relates to issues #11 and #25.

**Built in part, 22 December 2026 ([SES-008](../handoff/decisions/SES-008.md)):** receipt v0.2 for identity-only peers, used first by the WordPress plugin. The limits live on each receipt; there is no separate sign-in session record, and the portal part (section 3.4) is not built.

## In plain English

Today an app session lasts only as long as one short-lived sign-in ticket (the access token): about five minutes. WordPress shoppers are signed out every five minutes, so orders can become guest orders. AccessLobby's own sign-out page stops working when its cookie expires, and late form submissions are lost.

This proposal makes each app session last as long as the person's **AccessLobby sign-in**. The sign-in ends after inactivity (proposed 2 hours) or a fixed maximum (proposed 12 hours). Every existing way to end a session still takes effect within about two minutes: sign-out, operator or self-service ending, and suspending a person or an app.

Apps that only need to know *who* the person is need no new secret. AccessLobby's portal, and any app that calls AccessLobby for the person later, renews tickets from its server, never in the browser. Peers that do not upgrade keep today's behaviour.

## 1. Problem and evidence

Access tokens last 300 seconds. The realm template sets no lifespan, and tooling treats 300 as policy: `infra/scripts/request-fixture-recovery-email.mjs` fails with `realm_policy_mismatch` otherwise, and `iam-privileged-mfa-smoke.mjs` asserts it. No client uses refresh tokens (ADR 003, 010, 019). Every session is capped by the token:

| Component | Where | Current cutoff |
| --- | --- | --- |
| Web portal | `apps/web/lib/oidc.ts` line 129; `apps/web/app/auth/callback/route.ts` line 38 | `min(received + min(expires_in, 3600), access.exp)`, then also the receipt expiry |
| API receipts | `apps/api/src/peer-sessions.ts` line 30 | `min(now + 3600, bearer exp)` |
| WordPress | `integrations/wordpress/src/Oidc.php` line 151; `Sessions.php` lines 45 and 69 | WordPress session token and auth cookie use `min(now + 3600, id exp, access exp)` |
| WordPress checks | `Reconciler.php` lines 121–127 | Status may shorten but never extend `expiresAt` |
| Reference consumer | `examples/reference-consumer/server.mjs` lines 346–352 | Same token cap |
| Web receipt validation | `apps/web/lib/session-receipt.ts` lines 75 and 107 | Rejects receipts over one hour or past the cookie |

Effects: the WooCommerce session ends mid-checkout. `/sign-out` calls `getCurrentIdentity()`, so after expiry the person cannot choose "all connected apps", and `/auth/logout` cannot record `/v1/session/end` without a live bearer. The cookie holds the only bearer, so a later POST is lost.

Two hidden limits would break a naive extension:

- Revocation markers in `revoked_oidc_sessions` last **2 hours** (`apps/api/src/logout.ts` line 78), and WordPress keeps `revoked_sid` for **3,900 seconds** (`Sessions.php` line 105). A 12-hour receipt would become active again when its marker lapsed.
- The person cutoff compares the token's `iat` (`identity.ts` line 12). The cutoff deletes receipts (`person-controls.ts` line 89, `invalidate-person-authentication.ts` line 91), but a token refreshed after it has a new `iat` and would pass.

## 2. Options considered

| | A. Peer refresh rotation | B. Session-following receipts | C. Longer access tokens | D. Do nothing |
| --- | --- | --- | --- | --- |
| What changes | Enable "Revoke Refresh Token" in the shared realm. Each peer stores and rotates refresh tokens. | AccessLobby records the sign-in session. Receipts follow its idle and absolute limits. Only API-calling backends refresh. | Realm access token lifespan raised, for example to 15 minutes. | Nothing. |
| Session length | Up to the issuer session, but the code still caps at 1 hour until every peer changes | Profile limits, for example 12 hours | 15 minutes | 5 minutes |
| Identity-only peers (WordPress, reference consumer) | Must become confidential, store a credential and handle rotation races | Change the cap and keep honouring 30-second status checks. No new secret. | Longer sessions without code changes, still capped | Broken |
| API-calling peers (web portal, Matlao) | Works | Server-side refresh, as in A, for those backends only | Still capped | Broken |
| Revocation | Keycloak refresh fails after logout. AccessLobby has no view of it. | Unchanged AccessLobby control within 30 s + <90 s grace | A stolen bearer stays valid for longer at every API | Unchanged |
| Realm effect | Realm-wide rotation setting. Every refreshing client must handle reuse failure. | SSO idle and maximum values aligned. Rotation is needed only once a refreshing client exists. | Realm-wide. Breaks the 300-second tooling checks. Increases every token's exposure. | None |
| Security trade-off | A refresh credential in every peer, including PHP hosts | One stateless capability per peer, checked centrally | Larger bearer replay window everywhere | None |

**C, client-scoped**: a per-client lifespan override (for example WordPress at 60 minutes) gives up to 1-hour sessions without code or realm-wide change, at the cost of that client's bearer window. Possible interim only (decision 10).

**Recommendation: B, plus server-side refresh only for confidential backends that call AccessLobby later.** Credentials stay out of identity-only peers, and AccessLobby stays authoritative over revocation.

## 3. Proposed design

### 3.1 Sign-in session record

The API keeps one **sign-in session** per `(issuer, sid)`. It is created or found on the first receipt issuance or first-party bearer use for that `sid`.

- **Absolute expiry** = `auth_time` + profile maximum. Verify that the installed engine puts `auth_time` in access tokens; otherwise use the first `iat` seen, which can only shorten the session.
- **Idle expiry** = `last_activity` + profile idle timeout. Activity is a successful status check, receipt issuance or first-party API call with that `sid`. Checks already run only on the person's own requests (WordPress `current_user`, web `proxy.ts`). The contract will say background polling is not activity.
- **Ending**: idle or absolute expiry makes the record inactive; revocation ends it permanently. An idle-expired record reopens only for a token with a later `auth_time`, meaning real re-authentication (decision 8).
- **Clock safety**: idle updates use database `clock_timestamp()` under the existing lock order (application → person → record) and never move absolute expiry.

### 3.2 Receipt contract `accesslobby.peer-session.v0.2`

- A peer opts in with `x-accesslobby-session-receipt: 2`. Value `1` keeps the exact v0.1 shape and limits, which WordPress alpha.4 and the web require (both reject a later `expiresAt`). `/v1/consumer-capabilities` advertises both.
- v0.2 issue: `expiresAt` is the absolute expiry and never increases; plus `idleTimeoutSeconds`, `idleExpiresAt`, `checkAfterSeconds: 30`, `offlineGraceSeconds: 90` and `profile`. Not tied to bearer `exp`.
- v0.2 status adds the current `idleExpiresAt`. `active: false` and outage handling are unchanged (deny after under 90 seconds without success).
- v0.1 receipts are also checked against the record, which can only shorten them.

### 3.3 Revocation, unchanged and still effective

Backchannel logout, `/v1/session/end`, `/v1/peer-sessions/end`, person cutoff and suspension end the record (`state = ended`, with a reason) in their existing transactions. App suspension and account or operator session ending keep removing only their receipts. Status already checks person, admission and markers, and will also check the record, so peers still observe endings within the 30-second check plus under 90 seconds of grace. Two fixes are required:

1. Revocation markers and the WordPress `revoked_sid` state must be kept at least until the record's absolute expiry. Ended records must be kept until that time too.
2. The person cutoff must also end every record for that person. The API must refuse a bearer whose `(issuer, sid)` record has ended, and must compare `auth_time` as well as `iat`. A refreshed token on an ended `sid` then fails.

### 3.4 The AccessLobby web portal

Every portal page calls the API with the person's bearer, so a session-following receipt alone is not enough.

| Option | Assessment |
| --- | --- |
| **(a) Confidential backend, server-side refresh rotation** *(recommended)* | Standard; API bearer model unchanged; refresh keeps Keycloak's idle timer alive. **`accesslobby-web` is a public client today** (`infra/keycloak/realm.template.json` line 24). It must become confidential (secret or `private_key_jwt` via private IAM, never committed), and the token exchange must authenticate. |
| (b) Receipt as the portal's API credential | No refresh tokens, but a second API authentication model across every first-party route; `acr` step-up and cutoff need reimplementation. Deferred. |
| (c) Quiet re-authentication (`prompt=none`) | No client change, but loses POSTs and cannot redirect fetch or RSC requests. Fallback only. |

For (a), refresh tokens cannot live in the cookie: ADR 019 forbids `Set-Cookie` on protected reads and rotation needs an atomic replacement. The cookie carries an opaque handle in a new versioned envelope (older readers fail closed). A **server-side store** shared by web instances holds the encrypted refresh token, access token and `sid`. One refresh per handle runs under a row lock when under 60 seconds remain; a rejected or reused refresh token ends that portal session. This fixes sign-out and lost forms. Storage is decision 7.

### 3.5 Keycloak alignment

Keycloak sends **no backchannel logout when a session merely idles out or reaches its maximum**, so AccessLobby enforces its own limits and Keycloak is set to match:

- **SSO Session Idle / Max** = standard profile (2 h / 12 h *proposed*). The template sets neither, so Keycloak defaults (30 min / 10 h) apply unless the live realm differs; verify.
- **Remember-me idle / max**: only if remember-me is approved. **Client Session Idle / Max** for `accesslobby-web`: no longer than SSO values.
- **Revoke Refresh Token** on, reuse 0, before the first client refreshes (none does today). *Update, 12 December 2026:* Matlao staging now refreshes; the template and reconciler set this, see [SES-002](../handoff/DECISIONS_LOG.md#ses-002).
- **Access token lifespan** stays 300 s, with the tooling checks unchanged.

Keycloak's idle timer moves only on sign-in and refresh, not WordPress page views, so its session may lapse first. That affects only new sign-ins elsewhere and portal refresh (which falls back to signing in); the record stays authoritative for existing receipts. Keycloak console sign-outs reach the API only if the portal was in that session, so operators should use AccessLobby's cutoff and session-ending routes.

### 3.6 Profiles (configurable policy)

| Profile | Idle | Maximum | Applies when |
| --- | --- | --- | --- |
| Standard | 2 h *proposed* | 12 h *proposed* | Default |
| Remember me on this device | 7 or 14 days *undecided* | 30 days *proposed* | The person's choice at sign-in. Needs Keycloak Remember Me plus a mapper exposing the choice; verify. |
| Privileged | 15 min *proposed* | 8 h *proposed* | Operator console (`acr` 2). An idle gap requires step-up again. |
| Shared device | Short, for example 15 min *proposed* | One shift *proposed* | Clients flagged as shared terminals (for example POS). Remember-me refused. |

Limits are validated API configuration with hard upper bounds. Each record stores its policy version; later changes may shorten, never lengthen, existing records.

### 3.7 What peers must do

- **Identity-only peers** (WordPress, reference consumer, sign-in-only apps): request v0.2, set the local session to `expiresAt`, keep 30-second checks on user requests and keep `revoked_sid` until `expiresAt`. No new secret.
- **API-calling peers** (the portal; Matlao if it calls AccessLobby APIs later): confidential client, server-side refresh with rotation as in 3.4, never in the browser, plus v0.2 receipts for session life.
- **Peers that never upgrade**: unchanged.

### 3.8 Data model sketch (not SQL)

- **New `sign_in_sessions`**: issuer + sid (key), person_id, profile, policy_version, auth_time, absolute_expires_at, idle_timeout_seconds, last_activity_at, state, ended_reason, ended_at, created_at. Indexed by person and expiry; bounded cleanup after absolute expiry. No tokens, subjects or device data.
- **`peer_session_receipts`**: add contract_version. `expires_at` holds the absolute expiry for v0.2.
- **`revoked_oidc_sessions`**: marker expiry becomes the later of 2 hours and the record's absolute expiry.
- **Web session store** (decision 7): handle, encrypted refresh token and access token, sid, rotation counter, updated_at, expiry.
- **Applications**: an optional `session_profile` flag for shared-device clients.

### 3.9 Rollout and compatibility

1. Record owner decisions. Additive migration 018; API records sign-in sessions, extends markers, ends records on revocation and adds the `auth_time` cutoff while still issuing only v0.1 (safe alone).
2. Align Keycloak SSO settings on staging (protected operation).
3. Enable v0.2 behind a flag; update and qualify the reference consumer.
4. WordPress connector alpha.5 with v0.2 and longer `revoked_sid`; alpha.4 sites keep v0.1.
5. Confidential portal with server-side store and refresh.
6. Contract docs, onboarding and runbooks.

Older peers keep v0.1; existing sessions stay bounded until the next sign-in.

### 3.10 Rollback

Turn the v0.2 flag off so new receipts are v0.1; optionally end existing v0.2 receipts in bulk with an operator command, after which peers sign people in again. The migration is additive and retained. WordPress can return to alpha.4; status checks still bound its sealed v0.2 data. The portal's handle envelope fails closed in older releases (ADR 019 pattern); reverting the client to public is a separate protected IAM change.

### 3.11 What would prove it

- **API and PostgreSQL**: idle bump and expiry; maximum from `auth_time`; every revocation path seen by status within 30 s + <90 s; marker outlives receipt; refreshed token after cutoff refused; v0.1 unchanged but shortened by an ended record; lock order, concurrency, clock rollback.
- **Web**: single-flight rotation, reuse detection, no `Set-Cookie` on protected reads, sign-out and form POST 6 minutes after sign-in, old-binary rollback.
- **WordPress (PHP)** and **reference consumer**: session survives past 5 minutes, idle retirement, v0.1/v0.2 compatibility matrix, diagnostics.
- **Staging**: a shortened test profile (for example 3 min idle, 10 min maximum), then one real-time standard soak over 2 hours. Show a WooCommerce checkout after 20 minutes attributed to the account; "all connected apps" reaching WordPress within 2 minutes; cutoff and suspension; the Keycloak idle-lapse case; portal forms after token expiry. Owner acceptance is separate.

## 4. Risks

- **Longer stolen-cookie window**: up to 12 hours instead of 5 minutes unless idle. Mitigated by revocation within about 2 minutes on every check, the idle limit, shorter privileged and shared-device profiles and existing HttpOnly/Secure/SameSite cookies. A peer polling in the background could hold a session to its maximum; the contract forbids it but cannot enforce it.
- **Realm-wide settings**: SSO limits and rotation affect every client. No current client refreshes, so impact is low; staging qualification and a protected change record are required.
- **WordPress 5-minute issue**: today, sign-in at 10:00 ends about 10:05, and a 10:20 checkout is a guest order. Under B the receipt runs to 22:00 with 2 h idle; each page view's status check bumps idle, so checkout at 10:20, or 13:00 after steady browsing, stays signed in. After 2 idle hours the next page view retires the session cleanly. Decision 10 offers a 60-minute interim.
- **Keycloak idle-expiry blindness**: no event when Keycloak idles out or hits its maximum. AccessLobby enforces its own limits, with its maximum at or below Keycloak's; see 3.5.
- **Missed peer backchannel**: relies on the API marker, which the peer's "all apps" route records today. Peers forwarding verified logout tokens is a future option.
- **Complexity**: new authoritative state, plus secret rotation and a token store for the portal.

## 5. Effort estimate

Engineer-days, estimates only, excluding owner review time:

| Component | Range |
| --- | --- |
| API (record, v0.2, activity, revocation, cutoff, markers, configuration, capabilities) | 5–8 |
| Migration 018 and rehearsal | 1–2 |
| Web (confidential exchange, token store, refresh, envelope, sign-out) | 6–10 |
| Realm and IAM tooling (client secret, SSO values, reconciler, checks) | 2–4 |
| WordPress plugin alpha.5 | 3–5 |
| Reference consumer | 1–2 |
| Contract docs, onboarding, runbooks | 1–2 |
| Tests and CI fixtures (overlaps the components above) | 4–6 |
| Staging qualification, including timed soaks | 3–5 elapsed |
| **Total** | **about 26–44** |

## 6. Decisions the owner must make

Each item gives the recommendation, alternative and default.

1. **Approve B.** *Rec*: B plus server-side refresh for API-calling backends. *Alt*: A. **Owner decision, 11 December 2026: "Yes, B."**
2. **Standard profile.** *Rec*: 2 h idle, 12 h maximum. *Alt*: 1 h, 8 h. **Owner decision, 11 December 2026: "Yes" to 2 hours idle and 12 hours maximum.**
3. **Remember me.** *Rec*: second phase, 30 days maximum, 7 days idle. *Alt*: 14 days idle. *Default*: off.
4. **Privileged.** *Rec*: 15 min idle, 8 h maximum, step-up after an idle gap. *Alt*: 30 min idle. *Default*: rec.
5. **Shared device.** *Rec*: per-client flag, maximum one shift (owner sets hours), short idle, no remember-me. *Alt*: add a local POS PIN. *Default*: none until a POS peer registers.
6. **Portal tokens.** *Rec*: (a) confidential backend with refresh rotation. *Alt*: (b) or (c). *Default*: (a).
7. **Refresh token store.** *Rec*: dedicated table, encrypted under a web-only key. *Alt*: web-owned Redis or PostgreSQL. *Default*: rec.
8. **Reopening after idle.** *Rec*: require re-authentication (newer `auth_time`). *Alt*: allow quiet sign-in while Keycloak's session lives. *Default*: rec.
9. **Keycloak alignment.** *Rec*: SSO Idle/Max equal to the standard profile, short access tokens (300 s, or the 900 s stop-gap value the owner approved on 11 December 2026 until B ships — the post-B value stays open), rotation on before the first refresh. *Alt*: keep current values and accept earlier issuer expiry. *Default*: rec, as a protected change.
10. **WordPress interim.** *Rec*: a 60-minute token override for the WordPress client only until alpha.5, if the owner accepts its longer bearer window. *Alt*: none. *Default*: none.
11. **Matlao and similar peers.** *Rec*: v0.2 if identity-only; server-side refresh after decision 9 if calling AccessLobby APIs. *Alt*: A for that peer only (up to 1 h). *Default*: rec.

### Stop-gap approved with this record

On 11 December 2026 the owner approved raising the realm access-token lifespan from 300 to 900 seconds for all clients while B is built ("Yes" to the 15-minute stop-gap). It is delivered separately so it can ship before B. It lengthens bearer validity; the API still checks session markers, person cutoff and suspension on every call. Decision 10 (a WordPress-only 60-minute override) is not needed while the stop-gap is in place unless the owner asks for it.

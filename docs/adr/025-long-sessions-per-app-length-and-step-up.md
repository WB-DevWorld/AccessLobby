# ADR 025 — Long sign-in sessions, per-app session length and step-up for sensitive actions

Status: **Proposed — 12 December 2026.** The owner gave the direction quoted below; the numbers, mechanisms and the open decisions in section 12 are recommendations, not agreements. Amends the **numbers** of ADR 022 decision 2 (2 hours idle, 12 hours maximum) and keeps ADR 022's accepted **architecture** (option B: receipts and sessions follow the AccessLobby sign-in session; access tokens stay short). Written against main `4576008`. This record changes no code, migration, realm or live setting. Builds on ADR 003, 017, 018, 019, 021 and 022. Relates to issues #11 and #25.

## Owner direction

On 12 December 2026 the owner wrote:

> "Cant we also keep people signed in for weeks? and just enforce verification or authentication for sensitive actions. Also we could allow each app to state how long they want their users to start signed in to the specific app. The default can be for weeks, that is the same as AccessLobby's own site or they can start their apps choice in mintues, hours, days, weeks."

This record reads "start signed in" as "stay signed in" and "start their apps choice" as "set their app's choice".

## In plain English

People stay signed in to AccessLobby for **weeks** on their own devices: proposed **14 days without use** or **30 days at most**, whichever comes first. Apps follow that sign-in, as ADR 022 already decided, so a WordPress shopper or a Matlao user is not asked for a password every few hours.

Long sessions are safe only if three things hold:

1. **Sensitive actions ask again.** Changing a password, email or second factor, closing the account, handing over an organisation, and all operator actions require a fresh sign-in (and a second factor where the person or role has one), however long the session is.
2. **Endings still work within about two minutes.** Sign-out, "sign out everywhere", suspension, removing an app and operator cutoffs keep reaching every participating app through the 30-second receipt checks.
3. **People can see and end their devices.** A device list shows where the person is signed in and lets them sign out one device, all other devices or everywhere.

Each app can choose a **shorter** sign-in length for itself, in minutes, hours, days or weeks. The default is AccessLobby's own length. A banking-style app can say "15 minutes": after 15 minutes since the person last proved who they are, that app sends them through sign-in again and Keycloak asks for the password. Other apps are not affected.

Access tokens stay short (15 minutes once PR #150 merges; 5 minutes on main today). No app keeps a long-lived token in the browser.

## 1. What this changes in ADR 022

| ADR 022 item | Status | This record |
| --- | --- | --- |
| Option B: receipts follow the sign-in session record; server-side refresh only for API-calling confidential backends (decision 1) | **Accepted, kept** | Unchanged. All mechanisms below build on the sign-in session record (ADR 022 §3.1) and receipt v0.2 (§3.2). |
| Standard profile 2 h idle, 12 h maximum (decision 2) | **Accepted, amended** | Becomes the **short** profile (section 3, decision 2). The **default** becomes the long profile, 14 days idle and 30 days maximum (decision 1). |
| Remember me (decision 3), privileged (4), shared device (5) | Open | Replaced by section 3 and the per-app length in section 4. The privileged profile is kept and reached by step-up (section 5). |
| Reopening after idle needs a later `auth_time` (decision 8) | Open | Recommended again, and extended to records ended remotely from the device list (section 7). |
| Keycloak alignment (decision 9) | Open | Updated values in section 3.2. |
| Access token 900 s stop-gap | Approved, PR #150 **open, not merged** | Unchanged. Access tokens stay short after B; long sessions never mean long tokens. |
| Revocation marker 13 h (PR #154, merged) | On main | Must grow to cover the longest record (section 6). *Update, 12 December 2026:* extended to 30 days + 1 hour in source, [SES-003](../handoff/DECISIONS_LOG.md#ses-003). |

## 2. What Keycloak 26.8.2 can and cannot do

Main pins the official image `quay.io/keycloak/keycloak:26.8.2-4` (`infra/keycloak/Dockerfile`, decision I-001 on PR #151). Staging was reported on 26.7.4. Each fact below was checked against the Keycloak documentation (server administration guide, upgrading guide, REST API reference) or, where noted, against the Keycloak source at tag `26.8.2`. Engine behaviour on the installed staging version still needs its own test.

| Need | Native in Keycloak 26.8.2? | Evidence and limits |
| --- | --- | --- |
| Weeks-long SSO session | **Yes.** Realm *SSO Session Idle* and *SSO Session Max*, plus optional *Remember Me* variants. | Server admin guide, "Session and token timeouts". The idle timer resets only when a client signs in or refreshes; page views at a peer do not move it. Sessions are stored in the database by default since 26.0 (`persistent-user-sessions`), so they survive restarts. |
| Session cookie that survives a browser restart | **Only with Remember Me.** | Source `AuthenticationManager.createLoginCookie`: without Remember Me the identity cookie has no max-age (ends with the browser); with it, the max-age is the Remember Me maximum. |
| Tell an app whether the person ticked "Remember me" | **No.** | Remember Me is a flag on the user session, not a session note, and no built-in protocol mapper puts it in a token (source `AuthenticationProcessor.attachSession`, `AuthenticationManager`). A custom mapper would be an extension (see I-001). This drives decision 2. |
| A different SSO length per client | **No.** The browser SSO session is one per realm. | *Client Session Idle/Max* overrides affect only that client's refresh tokens and must not exceed the realm values (validated since 26.5). Client `default_max_age` exists in the registration representation but is not enforced (source `OIDCClientRepresentation`; not converted by `DescriptionConverter`). AccessLobby therefore enforces per-app length itself (section 4). |
| Force re-authentication when the last sign-in is too old | **Yes**, when the client sends `max_age`. `prompt=login` always forces it. | Source `OIDCLoginProtocol.requireReauthentication`, `isAuthTimeExpired`. A real re-authentication updates the session's `AUTH_TIME` for **every** client of that session (`AuthenticationManager`, source line 1070–1078). |
| `auth_time` in access tokens | **Yes**, through the default `basic` client scope (since Keycloak 25). | Upgrading guide, "New default client scope basic". Not in lightweight access tokens. PR #154 already validates it in the API. |
| Step-up to a second factor | **Yes.** *Conditional – Level of Authentication* subflows, ACR-to-LoA mapping, `acr_values` or the `claims` parameter, per-level *Max Age*, client *Minimum ACR*. | Server admin guide, "Creating a browser login flow with step-up mechanism". Already used for operators (`docs/runbooks/privileged-mfa.md`, LoA2 max age 0). The request can be edited by the browser, so the app must check `acr` in the returned token. |
| Re-authentication before password, email or credential changes | **Yes**, for application-initiated actions (`kc_action`). | Every required action has a configurable maximum authentication age, default 300 s (source `RequiredActionProvider.getMaxAuthAge`). `delete_account` always re-authenticates. With step-up enabled, adding or deleting a second-factor credential needs an existing second factor. *Update Email* is a default feature in 26.8.2 (source `Profile`). Update Password offers "sign out from other devices" (`logout-sessions`). |
| Back-channel logout when a session idles out or reaches its maximum | **No.** | Unchanged from ADR 022 §3.5. AccessLobby must enforce its own limits. |
| Device list | **Partly.** The Account Console has *Device activity*. | It lists Keycloak sessions only, needs an account-console token, and cannot show AccessLobby's per-app receipts. AccessLobby builds its own list (section 7). |

## 3. Proposed defaults

### 3.1 Profiles

| Profile | Idle | Maximum | When |
| --- | --- | --- | --- |
| **Long (default)** | **14 days** *proposed* | **30 days** *proposed* | Every ordinary sign-in on a person's device. |
| Short (ADR 022 standard) | 2 h | 12 h | Only if the owner chooses a visible shared-device option that AccessLobby can actually observe (decision 2). |
| Privileged | 15 min *proposed* (ADR 022) | 8 h *proposed* (ADR 022) | Operator console reads. Every operator **action** also needs a fresh second factor (LoA2 max age 0, already configured for operators); decision 7. |
| Per-app | Set by each app, minutes to weeks, never longer than the long profile | | Section 4. |

The API keeps these as validated configuration with a **hard ceiling of 90 days** that no configuration can exceed. As in ADR 022, each record stores its policy version; a later change may shorten existing records, never lengthen them.

### 3.2 Keycloak settings to match

- **SSO Session Idle 14 days and SSO Session Max 30 days** (or the Remember Me variants with those values, decision 2). The realm template and `infra/keycloak/reconcile-realm.sh` set neither today, so Keycloak defaults (30 minutes and 10 hours) apply unless the live realm differs. Add both to the reconciler's update and readback, like the existing settings.
- **Required actions**: keep the 300 s maximum authentication age for Update Password, Update Email, Configure OTP, WebAuthn Register and Delete Credential, and set it explicitly in the reconciler so a console edit is detected. Turn on Update Password's "sign out from other devices" by default in the theme.
- **Access token** stays short (900 s after PR #150; tooling checks change with that PR, not here).
- **Client Session Idle/Max** for `accesslobby-web` once it refreshes (ADR 022 §3.4): equal to the profile, never above the realm values.

### 3.3 Why 14 and 30 days

Two weeks without use covers holidays and occasional shoppers; a 30-day ceiling forces a real password (or passkey) entry at least monthly on every device. Alternatives in decision 1: 7/30, 30/90.

## 4. Per-app session length

### 4.1 Meaning

An app's **session length** is the longest time a person may use that app since they **last proved who they are** (`auth_time`). When it passes, the app ends its local session and starts sign-in again with `max_age` set to the length, so Keycloak asks for the password (or passkey) again. Any real re-authentication (for this or another app in the same browser sign-in) starts a new period, because Keycloak updates `auth_time` for the whole session.

Counting from `auth_time` rather than from when the app session started is what makes a short length a real security control: sending the person back through a silent sign-in would prove nothing. Decision 4 offers the "silent recheck" alternative.

The app's local session also ends earlier if the AccessLobby sign-in ends (idle, maximum or any revocation in section 6).

### 4.2 Registration

| Item | Proposal |
| --- | --- |
| Field | `applications.session_max_seconds`, integer, nullable. **Null means "follow AccessLobby"**, which is the default. |
| Units shown | Minutes, hours, days or weeks. The web form converts to seconds; the API accepts seconds only. |
| Bounds | At least 5 minutes. At most the current long-profile maximum (30 days). If the owner later lowers AccessLobby's maximum, the effective value is the smaller of the two; nothing is rewritten. |
| Who sets it | The app owner, when requesting the app and later on an active app (decision 3). An operator with `application_operator` can override. Both are audited in `application_events` with the old and new value. |
| Review | Not part of the reviewed configuration hash: it can only shorten what AccessLobby already allows, and needs no IAM change. |
| Optional idle | Not in the first version (decision 5). An app may add its own shorter idle rule locally. |

Proposed route (first-party only, `accesslobby-web`): `PUT /v1/applications/:id/session-policy` with `{ sessionMaxSeconds: number|null, expectedVersion, reference }`, returning `accesslobby.application-session-policy.v0.1`. It requires recent authentication (section 5) because it changes how a whole app's users are treated.

### 4.3 How apps learn and enforce it

1. **At sign-in**, the app reads its own length (from `GET /v1/application-entry`, which gains an optional `sessionPolicy: { maxSeconds, followsAccessLobby }` field; adding a field is non-breaking) and sends `max_age=<maxSeconds>` on every authorization request. Apps that follow AccessLobby send no `max_age`.
2. **At the callback**, the app checks that the ID token contains `auth_time` and that `now - auth_time <= maxSeconds` (OIDC requires `auth_time` when `max_age` was sent).
3. **Receipt v0.2** (ADR 022 §3.2) gains three fields:
   - `authTime`: the signed `auth_time` of the bearer used for issue;
   - `appSessionMaxSeconds`: the app's length, or `null`;
   - `expiresAt` becomes `min(sign-in absolute expiry, authTime + appSessionMaxSeconds)`. It still never increases.
4. **Status checks** may return a shorter `expiresAt` when the owner shortens the length. They never extend it.
5. **The API refuses** to issue a v0.2 receipt when `authTime + appSessionMaxSeconds` has already passed, with **401 `reauthentication_required`** and `{ "maxAgeSeconds": n }`. The app then starts sign-in with `max_age=n`. v0.1 receipts keep their exact shape and one-hour cap and are not affected.

**Enforcement limits.** Keycloak re-authenticates only if the app sends `max_age`. AccessLobby enforces the length on v0.2 receipts and their status checks. An app that ignores both only weakens its own setting; that is the app owner's choice, and the conformance checklist tests it.

## 5. Step-up for sensitive actions

### 5.1 Actions in AccessLobby

| Action | Where it happens | Mechanism | Freshness |
| --- | --- | --- | --- |
| Change password | Keycloak, started from the portal with `kc_action=UPDATE_PASSWORD` | Native required-action maximum authentication age | 5 min, then password again |
| Change email | Keycloak, `kc_action=UPDATE_EMAIL`, with verification of the new address; switched on by `reconcile-realm.sh` since [EML-002](../handoff/DECISIONS_LOG.md#eml-002) | Native | 5 min |
| Add or remove a second factor or passkey | Keycloak, `kc_action=CONFIGURE_TOTP`, `webauthn-register(-passwordless)`, `delete_credential:<id>` | Native, plus the step-up rule that an existing second factor is needed to add or remove one | 5 min |
| Close the account | AccessLobby (not Keycloak's `delete_account`, which would remove the IAM user and orphan the durable person and links, ADR 001) | AccessLobby API guard: `auth_time` within 5 min, plus `acr` 2 if the person has a second factor | 5 min |
| Grant, remove or demote an organisation **owner**, or leave as owner (`PATCH`/`DELETE /v1/organizations/:id/members/:personId`) | AccessLobby | API guard | 10 min *proposed* |
| Change an app's designation, removal setting or session length (ADR 026, section 4) | AccessLobby | API guard; operators also `acr` 2 | 10 min |
| Every operator mutation (`/v1/admin/*` POST) | AccessLobby | Existing `acr` 2 check (`OPERATOR_MFA_REQUIRED`), LoA2 max age 0 | Every action |
| Sign out a device, all other devices or everywhere; remove an app's access | AccessLobby | **No step-up**: these only reduce access and must work for someone who fears their account is in use | — |

Today the portal has no controls for password, email or second factor (`apps/web/app/help/page.tsx` says so). People reach them through Keycloak's own pages; the gateway passes `/realms/accesslobby-first-party/account` (`infra/iam-gateway/default.conf` blocks only SAML, client registration and broker paths). Whether the Account Console is enabled in the live realm is unverified. Decision 8 asks whether to keep it reachable.

### 5.2 AccessLobby API guard

One helper, `requireRecentAuthentication(actor, maxAgeSeconds, { acr })`, runs inside the existing transaction after the person and session locks. It uses the already-validated `authTime` (PR #154) and `acr`. Failure returns **403 `recent_authentication_required`** with `{ "maxAgeSeconds": n, "acr": "2"|null }`. The web then redirects through `/auth/login?intent=reauthenticate` with `max_age=n` (and `acr_values=2` when asked), keeps only a safe queryless return path, and **never replays the mutation**, the same pattern as `operator_step_up_required` today. After the callback the web checks that `sub` and the resolved `person.id` are unchanged; a different person aborts and signs out (ADR 027).

### 5.3 How peers request step-up

| Need | Request | Peer must check | Keycloak support |
| --- | --- | --- | --- |
| Recent password (or passkey) | `max_age=<seconds>`; `max_age=0` or `prompt=login` for "always" | ID token `auth_time` within the window; `sub` unchanged | Native |
| Second factor | `acr_values=2` (non-essential) or `claims` with `acr` essential | ID token `acr` is `"2"`; `sub` unchanged | Native, but only for clients covered by an ACR-to-LoA mapping. Today the private helper maps it for `accesslobby-web` and the assurance test client only (`docs/runbooks/privileged-mfa.md`). A realm-level mapping (Keycloak's recommended practice) would cover peers; decision 9. A person without a second factor is sent through enrolment during step-up. |

Peers must not treat a step-up result for a different `sub` as success. They should verify step-up on the server, bind it to the pending action, and expire it with the action.

## 6. Revocation guarantees that make weeks safe

Unchanged from ADR 022 and still required:

- Every v0.2 receipt check (30 s, under 90 s grace) sees sign-out, "all connected apps" sign-out, self-service and operator session ending, person suspension and cutoff, admission revocation, app suspension, and app removal (ADR 026).
- Back-channel logout to registered peers, and the API's `revoked_oidc_sessions` markers.
- The person cutoff fences both `iat` and `auth_time` (PR #154, on main), so a refreshed token from an old sign-in is refused.

New or changed for long sessions:

1. **Marker lifetime follows the record.** PR #154 set one constant, 12 h + 1 h (`apps/api/src/logout.ts` lines 11–16), and WordPress keeps `revoked_sid` for 13 h (`Sessions.php` line 12). With 30-day records, a marker must live until the ended record's absolute expiry plus the margin: up to 30 days + 1 hour, never shorter than today. Cleanup is already bounded (500 rows per write). The WordPress plugin must keep `revoked_sid` until the receipt's `expiresAt`.
2. **Sign out everywhere (self-service).** Sets the person's own cutoff (`session_not_before = now`), the mechanism operators already use, and ends every record. Every app sees it at the next check.
3. **Sign out one device or all other devices.** Ends the chosen sign-in records (reason `remote_sign_out`) and their receipts, and writes markers. Keycloak's own session on that device stays alive, because the public API has no IAM administration credential. A record ended this way may be **reopened only by a token whose `auth_time` is later than the ending**, meaning someone typed the password on that device. Peers get 401 `reauthentication_required` and retry with `max_age=0`. A later private job may also delete the Keycloak session through the Admin REST API (`DELETE /admin/realms/{realm}/sessions/{session}`); decision 10.
4. **Password change ends other devices.** When the portal receives `kc_action_status=success` for `UPDATE_PASSWORD`, it calls "sign out all other devices". Keycloak's own "sign out from other devices" covers Keycloak sessions and sends back-channel logout only to clients that registered one, so AccessLobby does not rely on it alone.
5. **Idle still applies.** 14 days without any receipt check, sign-in or first-party call ends the record. Background polling is not activity (ADR 022).

What this cannot promise: a peer that never checks receipts and set its own long cookie keeps its local session until its own expiry; a stolen device that is still unlocked can be used until the person signs it out. The device list, step-up and the idle limit narrow that window; they do not remove it.

## 7. Device list

Built on ADR 022's sign-in records, grouped by `(issuer, sid)`:

- **Fields shown:** a coarse device label (browser family and operating system), first and last activity, the apps used in that sign-in (from receipts), "this device" marker, and profile.
- **Where the label comes from:** only from the portal's own request, when the portal takes part in that sign-in. Peers' servers do not see the browser. Otherwise the list says "Unknown device, first used with <app>". No IP address, location or full user-agent is stored (decision 6).
- **Actions:** sign out this device, sign out all other devices, sign out everywhere (section 6).
- **Built, 13 December 2026:** sign out all other devices (`POST /v1/account/devices/end-others`), without a device list. See [SES-006](../handoff/DECISIONS_LOG.md#ses-006). Since 14 December it also ends the Keycloak sessions, with the person's own token instead of the private job in decision 10 ([SES-007](../handoff/DECISIONS_LOG.md#ses-007)).
- **Route sketch:** `GET /v1/account/devices` returning `accesslobby.account-devices.v0.1`, and `POST /v1/account/devices/:handle/end`, `POST /v1/account/devices/end-others`, `POST /v1/account/sign-out-everywhere`. Handles are opaque per-row identifiers, as `console_handle` is for receipts today. The existing `/v1/account/sessions` (per-app associations) stays.

## 8. Contract changes (all opt-in)

| Contract | Change |
| --- | --- |
| `accesslobby.peer-session.v0.2` (ADR 022) | Adds `authTime`, `appSessionMaxSeconds`; `expiresAt` also capped by the app length |
| `accesslobby.app-entry.v0.1` | Optional `sessionPolicy` object (additive) |
| New error codes | 401 `reauthentication_required` (peer receipt issue), 403 `recent_authentication_required` (first-party sensitive actions) |
| `accesslobby.consumer-capabilities.v0.1` | Advertises per-app length and device-list support |
| New first-party contracts | `accesslobby.application-session-policy.v0.1`, `accesslobby.account-devices.v0.1` |

The peer guide gains these only when they ship; `docs/peers/README.md` marks them as proposed until then.

## 9. Rollout and rollback

1. Ship ADR 022 B with the short profile first (as accepted), including per-record markers.
2. Add device list and self-service endings (safe at any length).
3. Add step-up guard and the portal links for password, email and second factor.
4. Raise realm and API limits to the long profile on staging; run a shortened soak (for example 10 minutes idle, 30 minutes maximum) and one multi-day soak; owner acceptance.
5. Per-app length, receipt v0.2 fields, reference consumer and WordPress (`max_age`, `auth_time`).

Rollback: lower the API profile values (existing records shorten at their next check), restore the realm values, keep the additive columns.

## 10. Risks

- **Longer stolen-session window.** Up to 30 days on an unattended unlocked device. Mitigated by step-up for every action that could lock the person out, idle 14 days, device list, sign out everywhere and short access tokens.
- **Shared computers.** Without a remember-me signal in tokens, AccessLobby cannot shorten app sessions when someone signs in on a shared machine (decision 2). Kiosk-style apps should set a short per-app length.
- **Keycloak idle drift.** Keycloak's idle timer moves only on client sign-ins and refreshes, so a person using only WordPress for 14 days may be asked to sign in again when opening a new app, although WordPress stays signed in. Acceptable; it can only shorten.
- **More markers.** Up to 30 days of rows in `revoked_oidc_sessions`; bounded cleanup already exists.
- **Peers ignoring `max_age`.** Their own setting becomes advisory for them only.

## 11. Effort estimate

Engineer-days, estimates only, excluding owner review time. ADR 022's **26–44** is still needed in full.

| Addition in this record | Range |
| --- | --- |
| Long profile: realm and reconciler values with readback, API bounds and 90-day ceiling, per-record markers, WordPress `revoked_sid`, cleanup sizing tests | 2–4 |
| Remember Me handling if decision 2 chooses it (theme `login.ftl` override, copy) | 0.5–1.5 |
| Per-app length: column, owner and operator routes, web form with units, receipt fields, `sessionPolicy`, `reauthentication_required`, reference consumer and WordPress `max_age` and `auth_time` checks | 6–9 |
| Step-up: API guard, error, web re-authentication intent, owner-change and settings routes, portal links for password, email, second factor and passkey, reconciler required-action settings | 5–8 |
| Device list, remote endings, sign out everywhere, reopen-after-re-authentication rule | 4–6 |
| Contract, peer guide, runbooks | 1–2 |
| Extra tests and CI fixtures | 3–5 |
| Staging: shortened soak plus one multi-day soak (elapsed) | 2–4 |
| **Addition** | **about 23.5–39.5** |
| **Total with ADR 022** | **about 50–84** |

## 12. Owner decisions still open

| # | Decision | Recommendation | Alternative | Default if undecided |
| --- | --- | --- | --- | --- |
| 1 | Long default profile | 14 days idle, 30 days maximum, 90-day hard ceiling | 7/30 days; or 30/90 days | 14/30 days |
| 2 | Shared-device choice. *Decided 12 December 2026:* an unticked 30-day box, [SES-004](../handoff/DECISIONS_LOG.md#ses-004) | **No "remember me" box**: one long profile for everyone, with clear "Sign out of this device" and per-app lengths for kiosks. Keycloak cannot tell AccessLobby or apps what the person ticked, so a box would shorten only Keycloak's cookie, not app sessions | Keycloak Remember Me shown and pre-ticked, short profile (2 h/12 h) for unticked sign-ins enforced only by Keycloak; or a custom Keycloak mapper exposing the choice (needs an extension, against I-001) | No box; long profile |
| 3 | Who sets an app's length | App owner, audited, with recent authentication; operators can override | Operators only | Owner and operators |
| 4 | Meaning of the length | Time since the person last proved who they are (`auth_time`), enforced with `max_age` | Time since the app session started, with a silent recheck allowed | `auth_time` |
| 5 | Per-app idle limit | Not in the first version | Optional per-app idle, never above 14 days | None |
| 6 | Device label | Browser family and OS from the portal only; no IP or location | Add coarse country from IP | Browser and OS only |
| 7 | Privileged profile | Fresh second factor for every operator action (already), 15 min idle and 8 h maximum for console reads | 30 min idle | Recommendation |
| 8 | Keycloak Account Console | Keep it reachable until the portal offers password, email, second-factor and device controls, then block `/account` at the gateway | Block now | Reachable |
| 9 | Peers asking for a second factor | Allow `acr_values=2` for apps an operator enables, with a realm-level ACR-to-LoA mapping | Only `max_age` for peers | Only `max_age` |
| 10 | Remote device sign-out in Keycloak | AccessLobby ending plus reopen-only-after-re-authentication now; private Admin REST job later | Private job from the start | AccessLobby ending only |
| 11 | Sign-in freshness for organisation owner changes and app settings | 10 minutes | 5 minutes | 10 minutes |

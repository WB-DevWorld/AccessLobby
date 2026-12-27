# ADR 027 — More than one AccessLobby account in a browser

Status: **Option B implemented in source, 26 December 2026** ([ACC-002](../handoff/decisions/ACC-002.md), which also records what differs from section 4.3 and corrects section 1 after a browser test). Text below is the proposal of 12 December 2026. The owner gave the direction quoted below; the option chosen and the open decisions in section 8 are recommendations. Written against main `4576008`. This record changes no code, contract or live setting. Builds on ADR 005, 021, 022, 025 and decision I-001 (official Keycloak image; on PR #151). Relates to issue #11.

## Owner direction

Context: the owner asked whether a person can be signed in to more than one AccessLobby account in the same browser at once, as Google allows. Today the portal offers only "Sign in as another person", which sends `prompt=login` (`apps/web/lib/oidc.ts` line 82). On 12 December 2026 the owner wrote:

> "Let's setup this up and also other connected app should be aware how it works so that they can account for it if needed."

## In plain English

Google lets you be signed in to two accounts at once and pick one per tab. **Keycloak, which runs AccessLobby's sign-in, allows only one signed-in account per browser.** Signing in as a second person while the first is still signed in fails with Keycloak's error "You are already authenticated as different user … Please sign out first."

So the proposal is the closest honest equivalent:

- AccessLobby **remembers the accounts used on this device** (name and email only, never passwords or tokens) and shows them in an account chooser.
- **Switching** signs the current account out of AccessLobby and its connected apps **in this browser**, then signs the chosen account in, with its email already filled in. With a passkey this is one or two taps.
- Only **one account is active at a time** in a browser. Other browsers and devices are unaffected.

Connected apps must handle a change of person cleanly: end the old local session, start a new one, and never merge the two accounts. Section 6 is the short rule set, also added to the peer guide.

True simultaneous accounts would need a custom Keycloak extension, which the official-image decision (I-001) rules out for now.

## 1. What happens today

| Path | Code | Behaviour |
| --- | --- | --- |
| Account menu "Sign in as another person" | `apps/web/components/account-menu.tsx` line 36 → `/auth/login?intent=switch` | Starts sign-in with `prompt=login` without signing out first. |
| Invitation "Use a different account" | `apps/web/app/invitations/[id]/page.tsx` line 41 | Same. |
| Recovery "Open sign-in" | `apps/web/app/recovery/page.tsx` line 15 | Same. |
| Reference consumer "Connect" | `examples/reference-consumer/server.mjs` lines 314–317 | `prompt=login` and `max_age=0` to prove the **same** person again (ADR 005). |

**Finding from source reading, not yet reproduced in a browser.** In Keycloak 26.8.2 (and 26.7.4), `prompt=login` keeps the existing browser session and re-authenticates within it. If the person then enters a **different** account, `AuthenticationProcessor.attachSession` stops with `DIFFERENT_USER_AUTHENTICATED` ("You are already authenticated as different user … Please sign out first."). So "Sign in as another person" probably works only when the Keycloak session has already ended, and otherwise shows an engine error page. The web tests check only the outgoing URL (`apps/web/test/auth-navigation.test.ts`, `operator-step-up.test.ts`). A browser test against the pinned engine should confirm this before anyone relies on it; the recommended design fixes it either way.

## 2. What Keycloak 26.8.2 can and cannot do

Checked against the Keycloak documentation and the source at tag `26.8.2`:

| Question | Answer |
| --- | --- |
| Two signed-in accounts in one browser for one realm | **No.** One identity cookie per realm and browser, tied to one user session (`AuthenticationManager.createLoginCookie`). |
| `prompt=select_account` (account picker) | **Not supported.** The constant exists in `OIDCLoginProtocol` but nothing handles it, and discovery advertises only `none`, `login`, `consent` (and `create` when registration is on) (`OIDCWellKnownProvider`). Upstream feature requests keycloak/keycloak#42064 and #55503 were open on 12 December 2026. Keycloak behaves as if the value were absent. |
| `login_hint` | Pre-fills the username on the sign-in form. When a session already exists, it is **ignored** and the existing account is used silently (`CookieAuthenticator`). |
| `prompt=login` with another account | Refused with `DIFFERENT_USER_AUTHENTICATED` while the first session lives (section 1). |
| Switch without ending the first session | **No.** The only protocol way to drop the identity cookie is RP-initiated logout, which ends that Keycloak session and sends back-channel logout to every client that registered one. |
| Logout without a confirmation page | Needs `id_token_hint` with `post_logout_redirect_uri`; with only `client_id`, Keycloak may ask the person to confirm. The portal sends only `client_id` today (`apps/web/app/auth/logout/route.ts` lines 32–34). |

## 3. Options

| | A. Keycloak-native | B. Remembered accounts, one active (recommended) | C. B plus the portal keeping several accounts | D. Custom Keycloak extension |
| --- | --- | --- | --- | --- |
| What it is | Use what Keycloak offers | AccessLobby remembers accounts on the device and switches by signing out, then in with `login_hint` | The portal also keeps each account's refresh handle (ADR 022 §3.4) | Authenticator and cookie provider holding several identity cookies; picker on `prompt=select_account` |
| Simultaneous accounts | No | No: one active per browser | Portal could show several, but signing the second account in still ends the first account's Keycloak session and its refresh token | Yes, for apps that ask |
| Works today | Partly (switch probably broken, section 1) | Yes, with web changes only | No: blocked by the same engine rule | Needs a provider JAR in the image |
| Peers | Nothing new | Must handle a person change (section 6) | Same as B | Must handle per-request account choice |
| Fit with decisions | — | Fits I-001 and ADR 021 | Same as B, but it gains nothing the engine allows | **Conflicts with I-001** (official image, theme only); adds an upgrade and security-review burden on every Keycloak release |
| Effort | 0 | 5–8 days | +6–10 on top of B and ADR 022's portal work, for no real gain | 15–30 days plus ongoing |

**Recommendation: B.** Revisit D only if Keycloak ships `select_account` support upstream (then mostly configuration) or the owner relaxes I-001.

## 4. Design for option B

### 4.1 Remembered accounts

- A sealed, HttpOnly, `__Host-` cookie on the AccessLobby web origin, for example `__Host-al-accounts`, encrypted with the existing web key. It holds at most **5** entries: a random per-device handle, display name, the sign-in hint (email or username), and last used time. **No** tokens, person IDs, IAM subjects or receipts.
- Added after a successful portal sign-in. Kept 30 days after last use (the long profile in ADR 025).
- "Remove from this device" per entry, and "Forget all accounts on this device".
- A shared or public computer: the sign-out page offers "Sign out and forget this account on this device".

### 4.2 Chooser

A new page, for example `/accounts`, lists remembered accounts, the active one first, plus "Use another account". It is reachable from the account menu, the invitation and recovery pages, and from peers (section 4.4).

### 4.3 Switching

1. The person chooses another account. The page says plainly: "Switching signs <current name> out of AccessLobby and connected apps in this browser."
2. The portal records the ending (`POST /v1/session/end`, as "all connected apps" sign-out does today), then sends RP-initiated logout with `id_token_hint` (the portal keeps the ID token in its sealed session for this) and `post_logout_redirect_uri` set to a fixed portal path. Keycloak ends the session and sends back-channel logout to registered apps.
3. The portal starts sign-in with `prompt=login` and `login_hint` set to the chosen account's hint, and a sealed return path.
4. At the callback the portal checks that `/v1/me` resolved a person; if the person typed a different account than the one chosen, that is allowed and the list is updated.

"Sign in as another person", the invitation link and the recovery link all use this flow, which also fixes the error in section 1.

### 4.4 Peers starting a switch

A peer's "Not you? Switch account" link goes to `/accounts?client_id=<id>`. After switching, AccessLobby returns the person to that app's **registered launch URL** (ADR 018) or, failing that, the origin of its registered callback, never to a URL supplied in the link. The peer then starts its ordinary sign-in and receives the new account through silent SSO.

### 4.5 Fast re-authentication

Switching back always needs a real sign-in, because the other account's session was ended. Passkeys (Keycloak's `passkeys` feature is on by default in 26.8.2; separate work) make that one step. A password manager with the pre-filled email is the fallback.

## 5. Effect on other features

- **ADR 025 long sessions:** each switch ends a long session; remembered accounts do not keep any authority.
- **ADR 025 step-up:** a re-authentication that returns a different `sub` aborts the action and signs out (ADR 025 §5.2).
- **ADR 026 removal:** removal state belongs to a person, so switching never carries it to another account.
- **Organisation context cookie:** person-bound already (integration contract); a switch clears it.

## 6. Peer contract: when a different person signs in

These rules apply today as well, because the same browser can always be handed to someone else.

1. **Compare on every callback.** If the app already has a local session and the new callback resolves a different `sub` or a different `person.id`, end the old local session completely before creating the new one. Do this also when the new person comes from a silent sign-in.
2. **Never merge.** Do not move carts, drafts, uploads, roles or links from one person to the other. If the app wants to offer "keep this cart", ask the new person explicitly and treat it as their new action.
3. **Expect the old person's ending.** A switch ends the old browser session: back-channel logout (if registered) for the old `sid`, and `active: false` on the old receipt. Handle both exactly as sign-out.
4. **Treat `login_hint` as a suggestion.** An app may send it, for example to pre-fill the expected email during step-up. AccessLobby may ignore it, and it never proves who signs in. Always check the returned `sub`.
5. **Do not rely on `prompt=select_account`.** It is ignored today. To let the person choose, link to the AccessLobby account chooser (section 4.4).
6. **Step-up must keep the same person.** If a `max_age` or `acr_values` re-authentication returns a different `sub`, cancel the pending action and end the local session.
7. **Several tabs.** A tab still showing the old person must fail its next request cleanly (session cookie replaced, CSRF token bound to the old session) and reload as the new person.
8. **One AccessLobby account per browser.** An app that wants to show several accounts at once in its own interface must keep separate local sessions itself, and can obtain a fresh sign-in only for the account that is active in AccessLobby.

## 7. Effort estimate

Engineer-days, estimates only:

| Component | Range |
| --- | --- |
| Remembered-account cookie, chooser page, removal controls | 2–3 |
| Switch flow: ending, RP logout with `id_token_hint`, `login_hint`, return handling, peer entry with registered return | 2–3 |
| Browser test against the pinned engine (current error and the fix), unit tests | 1–1.5 |
| Peer guide section and conformance checklist items | 0.5 |
| **Total** | **about 5.5–8** |

## 8. Owner decisions still open

| # | Decision | Recommendation | Alternative | Default if undecided |
| --- | --- | --- | --- | --- |
| 1 | Approach | Option B: remembered accounts, one active per browser | Option D: custom Keycloak extension (needs an I-001 change) | B |
| 2 | Accounts remembered per device | 5 | 3 or 10 | 5 |
| 3 | What is remembered | Display name and email or username | Display name only; the person types the email | Name and email |
| 4 | Peer switch entry | `/accounts?client_id=…`, returning only to the registered launch URL | No peer entry; switch only inside AccessLobby | Peer entry allowed |
| 5 | Shared computers | Offer "sign out and forget this account" at sign-out | Never remember on any device until the person opts in | Offer at sign-out |
| 6 | Fix the current switch link before B | Yes: make "Sign in as another person" sign out first, as a small separate fix, after a browser test confirms the error | Wait for B | Fix first |

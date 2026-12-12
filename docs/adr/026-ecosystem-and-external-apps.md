# ADR 026 — Ecosystem peer apps and external apps: designation, consent and access removal

Status: **Proposed — 12 December 2026.** The owner gave the direction quoted below; everything else, including the open decisions in section 10, is a recommendation. Written against main `4576008`. This record changes no code, migration, realm, contract or live setting, and **does not open external publishers**: the external privacy profile in [the external app contract decision](../external-app-contract-decision.md) remains a separate gate. Builds on ADR 008, 011, 012, 015, 016, 017, 018 and 025. Relates to issue #11.

## Owner direction

On 12 December 2026 the owner wrote:

> "letting people remove app access (5) for apps not in our ecosystem of peer apps. Peer apps in our ecosystem can not be removed by users only admins or operator of ACcessLobby can remove them or can configure the settings for users to be able to remove access of peer apps"

> "Include conssent screen for apps not in our ecosystem of peer apps. also the admin should also be able to change the designation of the app from being an ecosystem peer app or not one."

On mobile and desktop apps, a sign-in button and developer libraries (section 8):

> "lets plan for this and start working towards it but its not a priority now."

## In plain English

Every registered app gets a clear **designation**:

- **Ecosystem peer app**: one of the owner's family of apps (POII, DonLoft, Matlao, the WordPress sites). People do not see a consent screen. They **cannot remove** these apps from their account, unless an AccessLobby operator turns that on for a particular app.
- **External app**: an app outside the family. The first time a person signs in, Keycloak shows a **consent screen** listing what the app will receive. The person can **remove** an external app at any time from "Apps with access", which withdraws consent, signs them out of that app everywhere and stops new sign-ins until they agree again.

Only AccessLobby operators can change an app's designation. Each change is recorded with a reason, needs a fresh second factor, and is carried out in Keycloak by the same private runner that activates apps.

External apps still cannot be switched on. Before they can, the owner must decide how much an outside publisher may learn about a person (for example, whether each publisher gets a different person identifier). This record prepares consent and removal so external apps can open once that is decided.

## 1. What exists today

| Where | Fact |
| --- | --- |
| `apps/api/migrations/004_applications.sql` | `applications.trust_class` is `unreviewed`, `first_party` or `external`. A check constraint allows `status = 'active'` only for `first_party`. |
| `application-reviews.ts`, `activation-jobs.ts` | Review approves `unreviewed` requests; the private worker activates them as `first_party` only. No route sets `external`. |
| `applications.ts` lines 113–120, 247–248; `account-sessions.ts` 52–54; `application-grants.ts` 48–55, 81–87; `application-launch.ts` 17 | Every admission, receipt, grant and launch predicate requires `status = 'active' AND trust_class = 'first_party'`. |
| `provision-app.ts` lines 25–31 | Peer clients are public, PKCE S256, standard flow only, with an `accesslobby-api` audience mapper. No `consentRequired`, no client-scope consent settings. `matchesClient` does not compare consent. |
| `account-application-access.ts` | "Apps with access" (`GET /v1/account/application-access`, `/apps/access`) lists **only explicit grants**. Apps a person uses through `authenticated_open` admission do not appear. |
| `account-sessions.ts` (`/v1/account/sessions`) | A person can end their own receipt-backed app sessions. This signs out; it does not remove access. |
| `infra/iam-gateway/default.conf` | Keycloak's Account Console (`/realms/accesslobby-first-party/account`) is reachable. Its Applications page can revoke consent and, in 26.8.2, end a client's sessions. |
| ADR 011, 012 (historical) | An app-scoped identity and consent preview existed on PR 61. ADR 013 excluded it; its migrations 007 and 008 must not be restored to fill gaps. |
| `docs/external-app-contract-decision.md` | Five owner decisions (pairwise subject, default claims, consent and retention ownership, restricted-entry models, issuer isolation) are still open. |

## 2. Designation

### 2.1 Field

**Recommended: reuse `applications.trust_class` as the designation.** Show `first_party` as **"Ecosystem peer app"** and `external` as **"External app"**. `unreviewed` means "not designated yet".

Why reuse it: every admission, receipt, grant and launch check already keys on it, so one value governs both trust and the consent and removal policy. A second column would create two answers to "is this app one of ours?".

Alternative (decision 1): a separate `ecosystem_designation` column, if the owner wants a partner-operated app to be treated as ecosystem for consent while still being reviewed as a different publisher.

### 2.2 New per-app setting

`applications.person_removal_allowed boolean NOT NULL DEFAULT false`. It matters only for ecosystem apps; external apps are always removable. Changed by `application_operator`, audited, with recent authentication and `acr` 2 (ADR 025 section 5).

### 2.3 Who changes the designation

- **Decide:** a current `application_reviewer` who does not own the app, with a reference and the inspected configuration hash, as for reviews today (`POST /v1/admin/applications/:id/designation`, contract `accesslobby.application-designation.v0.1`).
- **Carry out:** an `application_operator` queues a private job; the worker changes the Keycloak client (consent settings) and reads it back; only then does the registry change in the same transaction as the job success and audit. This matches the review-then-activate split of ADR 015 and 016.
- **Guards:** current role rechecked under lock; expected `administration_version`; `acr` 2 with LoA2 max age 0; bounded reference; immutable decision row (`application_designation_decisions`: app, from, to, reviewer, reference, configuration hash, decided at) plus `application_events`.

### 2.4 What a change does

| Change | Effect |
| --- | --- |
| Before activation (`unreviewed` to either) | Part of review. External approval stays blocked until the external profile is accepted (decision 2). |
| Ecosystem to external, active app | Keycloak `consentRequired` on. All current receipts for that app end, so each person sees the consent screen at the next sign-in. Grants stay. If the external profile uses per-publisher identifiers, every person's `sub` for this app changes and the app must re-link its users: **a migration, not a toggle**. The API refuses this change until the external profile and a re-link plan exist. |
| External to ecosystem | `consentRequired` off. Stored consents are kept as history in Keycloak and AccessLobby. The app starts receiving the universal `person.id` and first-party projections, so the change needs the owner's approval in addition to the reviewer (decision 3). |
| Removal setting on or off | Only changes what the person sees in "Apps with access". Existing removals stay removed. |

## 3. Consent screen (external apps only)

### 3.1 Keycloak configuration

Verified against the Keycloak 26.8.2 server administration guide and source:

- Client **Consent Required** on, **Display client on screen** on, **Client consent screen text** set by AccessLobby (not by the publisher).
- Each client scope shown (`profile`, `email`, later others) has **Display On Consent Screen** and **Consent Screen Text** written by AccessLobby in plain words ("Your name", "Your email address").
- The AccessLobby login theme styles the inherited consent page (`login-oauth-grant`); the theme folder holds only `register.ftl`, CSS and messages today.
- The provisioning worker (`provision-app.ts`) sets these values for external clients and `matchesClient` must compare `consentRequired` and the consent attributes, so drift fails readback.

What Keycloak does natively:

- Shows the screen on first sign-in and when newly requested scopes are not yet granted; `prompt=consent` forces it.
- **Rechecks consent on every refresh** (`AbstractRefreshTokenProvider` refuses with "Client no longer has requested consent from user").
- **Revoking consent** (Admin REST `DELETE /admin/realms/{realm}/users/{id}/consents/{client}`, or the Account Console) also revokes that client's offline tokens and, when a consent existed, back-channel-logs-out the client's sessions for that user (`UserConsentManager.revokeConsentToClient`, 26.8.2).

What Keycloak cannot do natively:

- Tell AccessLobby that a person consented or revoked. There is no outbound event webhook without an event-listener extension. AccessLobby's private worker can read stored admin and login events or a user's consents through the Admin REST API, but the public API cannot.
- Record which **version** of AccessLobby's wording the person saw. Keycloak stores the granted scopes and dates only.
- Show a different consent screen per organisation context.

### 3.2 AccessLobby's record

AccessLobby keeps its own `person_application_access` row per person and app (section 4.2). For an external app it records `consent_observed_at` when it first sees a token for that app issued after the last removal, which can only exist after a fresh consent because Keycloak will not issue one without it. It records the consent text version that was live in the registry at that time. Keycloak remains the authority for the stored consent itself.

## 4. "Apps with access"

### 4.1 What the person sees

One list at `/apps/access`, replacing the grants-only view, with one row per app the person **has a grant for, has used, or has consented to**:

- name, designation badge ("Ecosystem" or "External"), how access was given ("Open to all AccessLobby members", "Given by <app owner>", "You agreed on <date>"), last used, what the app receives (external apps: the consented scopes);
- **Sign out of this app** (existing `/v1/account/sessions` behaviour);
- **Remove access**: always for external apps; for ecosystem apps only when `person_removal_allowed` is on. Otherwise the row says "This app is part of AccessLobby. Contact the app owner or AccessLobby support to change your access."

### 4.2 Data

New table `person_application_access`: `person_id`, `application_id`, `first_used_at`, `last_used_at`, `state` (`active`, `removing`, `removed`), `removed_at`, `removed_by` (`self` or an operator), `iam_revoked_at`, `consent_observed_at`, `consent_text_version`. Written in the existing transactions of `GET /v1/me` (receipt issue) and `GET /v1/application-entry`, which every participating app already calls. No IAM subject, token, email or device data.

New route set (first-party, `accesslobby-web` only):

- `GET /v1/account/application-access` gains used and consented apps (contract `accesslobby.account-application-access.v0.2`; v0.1 keeps its grants-only shape for the current web build).
- `POST /v1/account/application-access/:applicationId/remove` with `expectedState`.
- `POST /v1/account/application-access/:applicationId/restore` (ecosystem apps only; external apps restore by consenting again at sign-in).

### 4.3 What removal does

In one AccessLobby transaction (locks: application, then person, as today):

1. Set `state = 'removing'`, `removed_at = now`, `removed_by = 'self'`.
2. Delete that person's receipts for the app (every browser), as account session ending already does, so every check returns `active: false` within about two minutes.
3. Write `account_security_events` and `application_events`.
4. For an **external** app, queue a private IAM job (new job type in the activation-jobs table and worker) that calls `DELETE /admin/realms/{realm}/users/{id}/consents/{client}`. On success the row becomes `removed` with `iam_revoked_at`.

After removal, `GET /v1/me` with a receipt request and `GET /v1/application-entry` for that person and app return **403 `application_access_removed`**:

- **External app:** while `removing`, always. After `removed`, until a token arrives with `iat` later than `iam_revoked_at`, which proves the person agreed again on the consent screen. That token clears the removal and records the new consent.
- **Ecosystem app with removal allowed:** until the person restores it in "Apps with access", or follows the "Add this app back" link that AccessLobby offers in the app's refusal page. There is no consent screen, so a silent sign-in must not re-add it.

Removal never deletes data the app already holds. The page says so, and links to the app's own privacy contact when the registry has one.

### 4.4 Interaction with `grant_required` admission

A grant is the app owner's decision; a removal is the person's decision. Keep them separate:

- **Removal does not revoke the owner's grant.** The grant row stays `active` and keeps its expiry. Entry needs both an active grant and no removal.
- **Re-adding** (consent again, or restore) does not need the app owner, because the grant was never touched. If the grant expired or was revoked meanwhile, the person gets the existing 403 `application_entry_denied`.
- The owner's grant list (`/v1/applications/:id/grants`) shows "Removed by the person" so owners do not re-grant in a loop.

Alternative (decision 5): removal also revokes the grant, so the owner must grant again.

### 4.5 Operators

Operators can remove any app from a person (`POST /v1/admin/people/:personId/applications/:applicationId/remove`, `identity_operator`, reference, `acr` 2), recorded with `removed_by` = operator. This satisfies "only admins or operator of AccessLobby can remove them" for ecosystem apps. Removing an app for **everyone** remains app suspension (ADR 017).

## 5. Mapping onto the code

| Concern | Files and tables |
| --- | --- |
| Designation and setting | `applications.trust_class` (existing), new `person_removal_allowed`, new `application_designation_decisions`; `application-reviews.ts` pattern for the decision route; `application-readiness.ts` and admin UI display |
| Carrying out in Keycloak | `activation-jobs.ts` and `activation-worker.ts` (new job kinds `designation_change`, `consent_revocation`); `provision-app.ts` `ClientRep`, desired client and `matchesClient` |
| Consent scopes and text | Realm reconciler or the worker sets client-scope consent text; theme `infra/keycloak/themes/accesslobby/login/` |
| Person list and removal | `account-application-access.ts` (v0.2 projection), new `person_application_access`; `account-sessions.ts` receipt deletion; web `apps/web/app/apps/access/page.tsx` and `lib/account-application-access.ts` |
| Admission checks | `applications.ts` admission and receipt predicates, `peer-sessions.ts`, `application-grants.ts` owner list annotation |
| Audit | `application_events`, `account_security_events` (extend its `action` check), `audit-tools.ts` filters |
| Migration | One additive migration after those claimed by open PRs (#155 and #158 claim 018 and 019; ADR 022 also needs one). Rollback keeps the columns. |

## 6. Peer contract

- New 403 **`application_access_removed`** from `GET /v1/me` (receipt issue) and `GET /v1/application-entry`. Show "You removed this app from your AccessLobby account" with **Add it back**, which links to AccessLobby. It is not an outage and not a refusal by the app owner.
- External apps must expect the consent screen, a person declining (`error=access_denied` at the callback), and `sub` changes if a per-publisher identifier is adopted.
- Ecosystem apps see no change unless an operator allows removal for them.
- Back-channel logout arrives on consent revocation for external apps; receipts end for both kinds.

The peer guide records this as proposed until it ships.

## 7. Keycloak Account Console

The Account Console lets a person revoke consent (good for external apps) and end an app's sessions (harmless: it does not remove access, and the person can sign in again). It cannot remove an ecosystem app, because ecosystem clients have no consent to revoke, and it does not update AccessLobby's list. ADR 025 decision 8 covers whether to keep it reachable.

## 8. Roadmap: mobile and desktop apps, sign-in button and libraries (planned, not a priority)

The owner wants this planned and started, not prioritised. Proposed order, each step its own small PR when capacity allows:

1. **Native app profile (design).** Public clients with Authorization Code and PKCE S256 only, using the system browser (no embedded web views), following RFC 8252. Redirects: claimed HTTPS links (Android App Links, iOS Universal Links) preferred; private-use URI schemes allowed only as an explicit `scheme:/path` pattern (Keycloak 21.1.2 and later refuse such schemes unless listed); loopback `http://127.0.0.1:{port}` for desktop. Registration needs a new platform value beside `web` and `wordpress`, a review checklist and origin proof that fits app-store identities instead of DNS TXT on a callback host. Token storage in the platform keystore. Refresh tokens only with rotation, bound to the AccessLobby sign-in record (ADR 022 and 025), and never `offline_access` without a separate decision.
2. **"Sign in with AccessLobby" button kit.** Static, accessible SVG and HTML/CSS in light and dark, minimum sizes, wording rules ("Sign in with AccessLobby", "Join with AccessLobby" for `prompt=create`), and a page in `docs/peers/`. No script, no tracking, no hosted iframe.
3. **Server libraries.** Thin wrappers around a standard OIDC library for Node (extracted from `examples/reference-consumer`) and PHP (from the WordPress connector): issuer pinning, PKCE, token checks, `/v1/me`, receipts v0.1 and v0.2, logout token checks, refusal classes, `max_age` and `auth_time` (ADR 025), and the account-change rule (ADR 027). Generated types from `docs/peers/openapi.json`.
4. **Mobile and desktop libraries** (Kotlin, Swift, then a desktop option) once step 1 is accepted and a real peer needs one.

Effort, indicative: native profile design 2–3; button kit 1–2; Node library 4–6; PHP library 4–6; each mobile library 6–10.

## 9. Effort estimate

Engineer-days, estimates only, excluding owner review time and the external privacy profile (not estimable until its five decisions are made).

| Component | Range |
| --- | --- |
| Migration: removal setting, designation decisions, `person_application_access`, check updates, rollback note | 1–2 |
| API: designation decision and execution, removal setting, person list v0.2, remove and restore, operator removal, admission and receipt checks, owner grant annotation | 5–8 |
| Private worker: designation and consent-revocation jobs, `provision-app.ts` consent fields and readback | 3–5 |
| Consent text, client-scope settings, theme consent page | 1.5–3 |
| Web: "Apps with access", operator designation and setting controls, refusal page | 3–5 |
| Peer contract, guide, error catalogue, OpenAPI | 1–1.5 |
| Tests, including the external path against a real engine in CI | 3–5 |
| **Total** | **about 17.5–29.5** |

## 10. Owner decisions still open

| # | Decision | Recommendation | Alternative | Default if undecided |
| --- | --- | --- | --- | --- |
| 1 | Designation field | Reuse `trust_class` (`first_party` = ecosystem, `external` = external) | Separate `ecosystem_designation` column | Reuse |
| 2 | Opening external apps | Keep the external privacy profile as a gate; build consent and removal now, activate external apps only after its five decisions | Allow external apps now with the universal `person.id` plus consent | Gate stays |
| 3 | Who approves a designation change | Independent reviewer decides, operator carries it out; external-to-ecosystem also needs the owner | Any `application_operator` alone | Reviewer plus operator |
| 4 | Ecosystem removal default | Not removable; operator may allow per app | Removable by default | Not removable |
| 5 | Removal of a `grant_required` app | Keep the owner's grant; removal blocks entry until the person re-adds | Revoke the grant too | Keep the grant |
| 6 | Restoring an ecosystem app | From "Apps with access" or the refusal page link | Only by signing in again | Explicit restore |
| 7 | Consent wording ownership | AccessLobby writes all consent text; publishers cannot change it | Publisher text reviewed at registration | AccessLobby |
| 8 | Record of consent | Keycloak stores consent; AccessLobby records when it observed a post-consent token and the text version | Private worker mirrors Keycloak consents on a schedule | Observed record |
| 9 | Operator removal for one person | `identity_operator`, reference, `acr` 2 | `application_operator` | `identity_operator` |
| 10 | Native apps, button kit, libraries | Plan as in section 8; start with the native profile design and button kit when capacity allows | Wait for a peer request | Planned, not scheduled |

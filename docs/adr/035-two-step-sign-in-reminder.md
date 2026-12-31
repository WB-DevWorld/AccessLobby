# ADR 035: Remind people to turn on two-step sign-in, in AccessLobby and in connected apps

Status: part 1 implemented and on new staging (PR 222); part 2 implemented (connected apps, `amr` claim).
Date: 18 December 2026. Requested by the owner, with two reference screenshots of a
"2FA off · Keep your account secure · Set up authenticator app · Remind me later" dialog.

## Problem

Two-step sign-in (an authenticator-app code after the password) exists today only in the
sign-in service's own account console. Nothing tells a person it is off, so almost nobody
turns it on. The owner asked for a reminder after sign-in on AccessLobby itself, and for
AccessLobby to ask every connected app to show a similar reminder after it receives the
person back from sign-in.

## Part 1: the AccessLobby website (implemented)

- **Signal.** After every completed sign-in, the website's callback asks the sign-in service
  `GET <issuer>/account/credentials?type=otp` with the person's **own** access token, in
  parallel with the account lookup it already makes. This is the same pattern as SES-007
  (ending other sessions): it reaches only that person's account and needs no administrator
  credential. Only the credential list's presence is read; no secret is read or kept.
- **Answer.** An `otp` entry with at least one credential is "on"; an empty one is "off";
  anything else (error, timeout, missing type, malformed reply) is "unknown". Only "off"
  shows the reminder, so nobody is told it is off on missing evidence.
- **Remembering it.** The callback stores only the word `off` in an HttpOnly cookie for the
  life of the sign-in cookie; any other answer clears it. The account pages read that cookie,
  so showing the reminder costs no API call on any page (api-style rule 2).
- **Reminder.** A modal dialog on every signed-in account page: status "Two-step sign-in is
  off", "Keep your account secure", **Set up authenticator app** (primary), **Remind me later**
  and "What is two-step sign-in?". Escape closes it for that page only.
- **Set up.** `/auth/login?intent=two-step` starts the sign-in service's own
  `kc_action=CONFIGURE_TOTP` application-initiated action on the AccessLobby-themed pages,
  then returns to `/two-step`. That return is a fresh sign-in, so the callback checks again
  and the reminder stops once it is on.
- **Remind me later.** A same-origin form post to `/two-step/later` sets an HttpOnly cookie
  for 7 days in that browser. It changes no account setting.
- **`/two-step`.** A stable public page (works signed out) that explains two-step sign-in,
  shows the current state when signed in (one live check), and starts setup. Connected apps
  link here.
- **Not offered (superseded 19 December 2026, see the redesign below).** "Use a different method"
  from the reference: passkeys and security keys were not offered yet (draft PR 162).

## Part 2: connected apps (implemented)

Connected apps' tokens are limited to their own roles (SCO-001), so they cannot ask the
account API, and the AccessLobby API holds no sign-in-service administrator key (ADR 015,
owner option A of 13 December). The standard way for an app to learn how a person signed in
is the OIDC `amr` claim (RFC 8176).

- **Signal.** Add the sign-in service's Authentication Method Reference mapper to every app
  client, and give the password step the reference `pwd` and the authenticator-code step
  `otp` in the browser flow. The ID token then says `"amr": ["pwd", "otp"]` when the person
  entered a code, and `["pwd"]` when they did not. Because the sign-in service always asks
  for the code when one is set up, `pwd` without `otp` means two-step sign-in is off.
- **What apps do** (to be added to the peer guide as section 16 when the claim ships):
  after sign-in, if the ID token has `amr` containing `pwd` and not `otp`, show their own
  reminder in their own look, with the same three choices. "Set up authenticator app" opens
  `<AccessLobby web origin>/two-step`. "Remind me later" is kept by the app for 7 days. A
  missing or unreadable `amr` shows nothing. The reminder never blocks entry and is never an
  authorization input.
- **Checked on the engine** (Keycloak 26.8.2, local, 18 December 2026): a password-only person
  gets `["pwd"]`; a person with an authenticator app gets `["pwd","otp"]`; both keep the same value
  when they enter a second app through the existing sign-in, with `prompt=none`, and on a later
  return to the first app. The reference needs a maximum age: without one the engine drops the
  methods within seconds and the claim comes out empty. The age is 30 days, the longest sign-in.
  A person who sets up an authenticator app during a sign-in keeps `["pwd"]` until their next full
  sign-in, so apps may remind them once more.
- **How it is applied.** `reconcile-realm.sh` gives the realm's browser flow password step the
  reference `pwd` and its authenticator-code step `otp` (each with the 30-day age), creates the
  client scope `accesslobby-sign-in-methods` with the AMR mapper (ID and access tokens), makes it a
  realm default for new apps, and adds it to every existing app that signs people in, except the
  website and the engine's own clients. Every value is read back; a mismatch stops the run. The
  flow's steps, requirements and order are not changed, so who is asked for a code stays the same.
- **Alternatives rejected.** An API field filled from the website's checks (wrong for people
  who never visit AccessLobby directly); an administrator key in the API (owner option A);
  giving apps account-API access (undoes SCO-001); forcing setup with a required action
  (the owner asked for a reminder with "Remind me later", not a requirement).

## Security keys and recovery codes (SIM-001)

With the optional sign-in methods flow, a security key or a recovery code is also a second step.
The website reads the full credential list and counts an authenticator app, a security key or
recovery codes as "on"; a passkey alone is a first step and does not. The reminder gains "Use a
different method", which opens the Security page. The security-key step carries the reference
`hwk` and the recovery-code step `otp` (RFC 8176), so apps still see "anything but `["pwd"]`"
as nothing to do.

## Reminder redesign for sign-up (19 December 2026)

The owner found that "Use a different method" scrolled the Security page behind a dialog that
stayed open, so nothing seemed to happen. The dialog now follows what raised sign-up in
Facebook's two-factor notification experiments (Golla et al., USENIX Security 2021, about
600,000 people per test): the person's first name in the headline (about +26%), a short
explanation of how it protects them (about +28%), a blocking prompt rather than a banner (about
+22%), a "Turn on" call to action next to a quieter "remind me later" (about +11%).

- **Every choice leaves the dialog.** "Turn on two-step sign-in" (authenticator app) and "Use a
  security key instead" start the engine action directly (`/auth/login?action=...`) and return to
  Security with a confirmation; nothing changes behind an open dialog.
- **First name.** The callback keeps the verified ID token's `given_name`, checked to letters,
  marks, apostrophes and hyphens (40 at most), in the same HttpOnly cookie as `off`
  (`off.<base64url>`). No new API call. Without a usable name the headline is "Protect your account".
- **Security page.** A panel above the cards states the one next step: turn it on (with the
  security-key alternative), then save recovery codes, then "well protected". The two-step card
  comes first and offers "Add security key" (`kc_action=webauthn-register`).
- **Security-key page.** The engine uses one page for passkeys and security keys; the theme's
  `webauthn-register.ftl` now names a security key correctly (title, explanation, button, label)
  when the policy does not require a discoverable credential.
- **Evidence.** Local Keycloak 26.8.2 with the repository realm, the real API and the production
  web build: authenticator app, recovery codes and security key (virtual authenticator) each
  completed from the reminder and the Security page; next sign-in asked for the code and showed no
  reminder; remind-me-later; axe (WCAG 2.2 AA rules) clean in light and dark.

## Connected apps start set-up in their own tab (31 December 2026)

A connected app's staff test found that following this ADR's app guidance (link to `/two-step`)
breaks set-up into parts: the app opened a new tab, the person signed in to AccessLobby's website
again, ended on AccessLobby's Security page, and the app's reminder stayed until the next sign-in,
so people thought it had failed. Part 2's guidance for apps is replaced: the app sends its own
authorization request again with `kc_action=CONFIGURE_TOTP` (or `webauthn-register`) in the same
tab. The engine opens straight on the set-up page (asking for the password first only when the
sign-in is older than the action's five-minute limit) and returns to the app's own callback with
its `state` and `kc_action_status`. On `success` the app hides its reminder at once; `amr` catches
up at the next full sign-in. `/two-step` stays as a fallback. No AccessLobby code or realm change
was needed: every app that signs people in can already use these application-initiated actions,
which the reconciler enables for self-service. Checked against Keycloak 26.8.2 with the repository
realm and theme ([peer guide section 16](../peers/README.md#16-remind-people-to-turn-on-two-step-sign-in), [TSS-002](../handoff/decisions/TSS-002.md)).

## Risks and reversal

Part 1 adds one call to the sign-in service per sign-in, with a 3-second limit; if it fails,
sign-in continues and no reminder shows. Reverse by deploying the previous web image; the
two cookies are then ignored.

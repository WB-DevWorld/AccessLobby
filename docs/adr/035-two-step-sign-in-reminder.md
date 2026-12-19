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
- **Not offered.** "Use a different method" from the reference: passkeys and security keys are
  not offered yet (draft PR 162), so only the authenticator app is shown.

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

## Risks and reversal

Part 1 adds one call to the sign-in service per sign-in, with a 3-second limit; if it fails,
sign-in continues and no reminder shows. Reverse by deploying the previous web image; the
two cookies are then ignored.

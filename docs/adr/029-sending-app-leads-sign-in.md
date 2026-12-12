# ADR 029 — The app that sends a person leads sign-in pages and emails

Status: **Proposed — 12 December 2026.** Implements the owner's request of that day; the choices below are recommendations until the owner accepts them by merging. Relates to issue #25. Builds on ADR 021 and 028 and decision I-001 (official Keycloak image).

## Problem

A person who came from Matlao received a verification email that never mentioned Matlao. The sign-in and registration pages named only AccessLobby too. The owner asked that "the app sending the user should be much more prominent even if AccessLobby is also mentioned", for connected apps of every kind.

## Decision

1. **The app's name leads.** Pages show the app name first, then one quieter line, "Secure sign-in by AccessLobby", with its mark. Long names are set smaller so the form stays on the first screen. The headings become "Sign in to *App*" and "Create an account to use *App*". The browser tab names the app.
2. **Emails follow.** Verification and password-reset emails open with the app name and say what the person can continue to. They state which account they are for, and name AccessLobby as the sender in the last line. They follow the reader's dark mode where the mail app supports it. A password reset also says that the password is shared by every connected app.
3. **Only the registered name is shown.** It is the Keycloak client name, which comes from a reviewed AccessLobby registration. Nothing in the sign-in request can change it. AccessLobby's own clients, unnamed clients and clients whose name is only their ID keep the AccessLobby wording.
4. **No engine extension.** The change is theme files and message texts on the official image. Keycloak gives pages the client, but gives email templates only a link. The template reads the client ID from that engine-made link and looks up a name that `reconcile-realm.sh` stored in the realm's message texts.

## Limits

- **Subject and sender.** The engine builds the subject before the template runs and passes no app to it. The subject is "Verify your email to continue" and the sender stays AccessLobby. Naming the app there needs a small Keycloak extension in the image, which I-001 excludes. The owner chose on 12 December 2026 to keep the official image.
- **New or renamed apps.** Emails use the neutral wording until the `iam-config` job runs again. Pages follow the client name at once.
- **Names with quotes, braces, angle brackets or backslashes** are not stored for emails.
- **Colours.** Pages keep AccessLobby's colours. Logos are covered by [ADR 030](030-app-logos.md).
- **Administrator-sent action emails** keep the engine's own wording.

## Upgrade note

`login/template.ftl` is a copy of the 26.8.2 layout. A test removes the additions and checks the rest against the upstream hash. Repeat that comparison when Keycloak is upgraded.

## Verification

The native recovery smoke runs the real reconcile script against a real engine, registers a person through a named app, and checks the page heading and both bodies of both emails. Results belong in the pull request, not here.

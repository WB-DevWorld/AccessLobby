# ADR 030 — App logos on sign-in pages

Status: **Accepted — 12 December 2026**, when the owner approved merging PR 170. Implements the owner's request of that day: people coming from another app should clearly see that app's branding beside AccessLobby's, and be told that the verification email comes from AccessLobby. Relates to issue #25. Extends ADR 029.

## Decision

1. **An application operator sets the logo** in the console, under the application's **Manage logo**. It follows the launch-link rules of ADR 018: active first-party apps only, a change reference, a stale-change check and operator history. Setting one needs no new sign-in approval, because it changes no sign-in setting.
2. **PNG only**, up to 256 KB, 64 to 2048 pixels a side and at most 4:1. SVG is refused because it can carry scripts. AccessLobby stores the bytes, so an app cannot swap its logo after review.
3. **The image comes from AccessLobby's own web address**, `/app-logo/<client-id>`. No other site learns that someone is signing in. The route is public, like the sign-in page, and answers 404 for an unknown, suspended or logo-less app alike. Changes appear within about five minutes.
4. **A missing logo leaves no gap.** The app's name still leads, as in ADR 029.
5. **Pages say who sends the email.** Sign-in, registration and the verify page each say that AccessLobby sends the verification email, and name the app it is for.
6. **The official Keycloak image stays.** The email subject and sender still say AccessLobby. The owner accepted this on 12 December 2026.

## Operation

- Migration 020 adds `application_logos`. Deploy the API before or with the web and IAM images.
- The `iam` service gets `ACCESSLOBBY_WEB_ORIGIN` from the existing `WEB_BASE_URL`. If it is empty, pages show names only.
- The API now accepts JSON bodies up to 400 KB, from 100 KB, to carry an image.
- Rollback: redeploy the previous images. The table can stay.

## Limits

- Owners cannot upload a logo themselves. They ask the operator, as for other changes to an active app.
- The support contact is separate: app managers set it themselves ([DEV-004](../handoff/decisions/DEV-004.md)).
- Emails name the app but do not show its logo. Many mail apps block images.
- An app known only through the older client list, without a registry entry, cannot have a logo.

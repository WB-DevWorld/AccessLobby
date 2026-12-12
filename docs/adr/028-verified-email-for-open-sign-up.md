# ADR 028 — Verified email for open sign-up

Status: **Proposed — 12 December 2026.** Implements the owner's request of that day to solve blocked new accounts "once and for all"; the choices below are recommendations until the owner accepts them by merging. Written against main `e40949f`. Relates to issue #25. Builds on ADR 001, 005 and 021.

## Problem

On 12 December 2026 a newly registered staging account signed in to AccessLobby and was then refused by Matlao. Read-only inspection of the staging realm showed:

| Observation | Value |
| --- | --- |
| Account | Enabled, `email_verified` false, no pending required action |
| AccessLobby events | `REGISTER`, `LOGIN` and `CODE_TO_TOKEN` all succeeded |
| Matlao registration | Active, `authenticated_open`, so per-app access was not the cause |
| Realm | `registrationAllowed` true, `verifyEmail` false, SMTP configured |

Matlao requires a signed `email_verified: true`. The WordPress connector requires it before it creates a local account. The [integration contract](../integration-contract-v0.1.md#join-and-account-linking) already says a Join callback completes "only after email verification". The realm allowed sign-up without it, sent no email, and AccessLobby offered no way to verify later. The same refusal was recorded on 9 December for another account.

## Decision

1. **Open sign-up requires verification.** `reconcile-realm.sh` refuses `PUBLIC_REGISTRATION_ENABLED=true` unless `IAM_VERIFY_EMAIL=true`, before it contacts the engine. `IAM_ALLOW_UNVERIFIED_REGISTRATION=true` is an opt-out for disposable CI realms. No Compose file passes it.
2. **Verification requires mail settings.** With `IAM_VERIFY_EMAIL=true` the script refuses before its write when the realm has no SMTP host or sender. This proves configuration, not delivery. A real mail test is still required.
3. **People can verify themselves at any time.** `/auth/login?intent=verify-email` starts Keycloak's `VERIFY_EMAIL` application-initiated action. The engine sends the email and proves the mailbox. AccessLobby holds no IAM administrator credential, and a caller cannot choose another action.
4. **AccessLobby says what is wrong.** The account page shows a notice when the signed token says the email is unverified. A missing claim shows nothing. `/verify-email` is a stable public page that works signed out.
5. **Peers say it too.** A peer that needs a verified email names that reason and links to `/verify-email`. It does not show a generic refusal. See the [peer guide](../peers/README.md#email-not-verified).
6. **Links outlive mail delivery.** Verification links last 30 minutes instead of the engine's 5. The portal's pending flow for registration and verification lasts 30 minutes too. Ordinary sign-in stays at 5.

## Rejected

- **Marking accounts verified by hand.** It asserts proof that nobody has, needs the IAM administrator login for each person, and fails again for the next account.
- **An operator "mark verified" button.** The public API and web deliberately hold no IAM administration credential.
- **Peers dropping the check.** Peers use the address for local accounts and contact. An unproven address lets one person register another person's mailbox.

## Consequences

- When verification is switched on for an existing realm, every account with an unverified email must verify at its next sign-in. Test accounts with addresses nobody can read cannot pass. Give them a readable mailbox or retire them first.
- An environment that has registration on and verification off fails its next `iam-config` run with the new IAM image. Set both switches together.
- Keycloak's own pages and events remain the record of verification. AccessLobby stores no copy.

## Evidence still required

Delivery on each environment, a new registration from a peer through to a local account, and the self-service action on the deployed engine. Merging this change proves none of these.

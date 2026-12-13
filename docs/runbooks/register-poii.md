# Register POII as an AccessLobby app

POII (`WB-DevWorld/POII`) is the owner's own app and is first party. It already has a "Sign in with AccessLobby" adapter (POII ADR-0012) that has run only against a mocked AccessLobby. This runbook registers POII's client in each environment through the [first-party registry path](../consumer-onboarding.md), the way Matlao was registered, then adds its client secret and logo.

A runbook explains how to do a job. It gives no permission to do it and is no evidence that it was done. POII sessions never carry out these steps; AccessLobby operators and the owner do. Production needs the owner's explicit yes.

The brief for the POII side (what POII must build, the test plan and open questions) is the owner's document "POII sign-in with AccessLobby: integration brief", 13 December 2026. POII must add session receipts, the entry check, server-side renewal with single-use refresh tokens and the verified-email rule before a real person relies on the client.

## Values

| Field | Staging | Production |
| --- | --- | --- |
| Client ID | `poii-staging` | `poii` |
| Name shown on sign-in pages | POII (staging) | POII |
| Callback URL | `https://poii-staging.cetechbpa.com/signin/accesslobby/callback` | `https://poii.cetechbpa.com/signin/accesslobby/callback` |
| Sign-out return URL | `https://poii-staging.cetechbpa.com/signin/accesslobby/signed-out` | `https://poii.cetechbpa.com/signin/accesslobby/signed-out` |
| Back-channel logout URL | `https://poii-staging.cetechbpa.com/signin/accesslobby/backchannel-logout` | `https://poii.cetechbpa.com/signin/accesslobby/backchannel-logout` |
| Visibility | `hidden` | `hidden` |
| Admission | `grant_required` | `grant_required` |
| DNS proof | TXT `_accesslobby-verify.poii-staging.cetechbpa.com` | TXT `_accesslobby-verify.poii.cetechbpa.com` |
| Request page | `https://staging.accesslobby.com/apps` | `https://app.accesslobby.com/apps` |
| Issuer given to POII | `https://stagingiam.accesslobby.com/realms/accesslobby-first-party` | `https://accounts.accesslobby.com/realms/accesslobby-first-party` |
| API given to POII | `https://stagingapi.accesslobby.com` | `https://api.accesslobby.com` |
| Web origin given to POII (for `/verify-email`) | `https://staging.accesslobby.com` | `https://app.accesslobby.com` |

Visibility and admission are what POII asked for. With `grant_required` the owner grants each person's AccessLobby ID at `/apps/manage/<application-id>/grants`, starting with her own; a new invitee is refused until granted. POII also refuses any AccessLobby identity that is not linked to a POII user, and creates nothing for it.

POII's back-channel endpoint verifies signed logout tokens (POII ADR-0012), so it may be registered from the start. The activated client is Authorization Code only with PKCE `S256`, the `accesslobby-api` access-token audience and `backchannel.logout.session.required=true`. An active registry row admits the client; do not add it to `ALLOWED_CLIENT_IDS`.

## Steps (staging first)

The client is activated public with PKCE S256 (the activation tool only activates public clients); the secret comes later in steps 7 and 8. POII may keep `scope=openid`: the audience comes from a client mapper and Keycloak's default scopes add `sid` and `email_verified`.

1. **Precheck the realm (IAM administrator, read-only).** Revoke Refresh Token on and Refresh Token Max Reuse 0 ([SES-002](../handoff/DECISIONS_LOG.md#ses-002)); Remember Me on with 30 days ([SES-004](../handoff/DECISIONS_LOG.md#ses-004)); registration and email verification on together, with a tested mail route ([ADR 028](../adr/028-verified-email-for-open-sign-up.md)). Record the readback.
2. **Request (owner).** Sign in on the request page and open Developer tools. Request the application with the values above.
3. **Prove the domain (owner).** Publish the TXT value shown on the request at the DNS proof name, in the `cetechbpa.com` DNS, then select **Verify DNS record**.
4. **Review.** Record a review reference classifying POII as first party.
5. **Activate (operator, private).** Follow [consumer onboarding](../consumer-onboarding.md) step 3 or the [reviewed activation runner](reviewed-activation-runner.md): `node dist/provision-app.js <application-UUID> --plan`, then `--activate-first-party <review-reference>`. The IAM credential is short-lived and never goes on the public API, in Git or in chat. The runner reads back the URLs, PKCE and audience before it activates.
6. **Logo (operator).** Console → POII → **Manage logo** ([ADR 030](../adr/030-app-logos.md)): PNG, up to 256 KB, 64 to 2048 px a side, at most 4:1. The owner supplies the file. Open sign-in from POII and confirm "Sign in to POII", the logo and the note that AccessLobby sends the email.
7. **Secret, POII side (owner).** Needed before POII renews sign-ins in production; on staging POII may renew as a public client first, as Matlao did. Generate a random secret of at least 32 bytes on the POII server and store it as `POII_ACCESSLOBBY_CLIENT_SECRET` in that environment's POII API settings in Dokploy. Nobody needs to see it. Restart POII's API; sign-in keeps working because AccessLobby ignores the secret until step 8.
8. **Secret, AccessLobby side (IAM administrator).** Follow the [client secret runbook](confidential-client-secret.md) with the same secret from a protected file. The activation tool refuses to re-activate a confidential client, so this always comes after step 5.
9. **Record** date, environment, client ID, application UUID and results in [CURRENT-WORK.md](../../CURRENT-WORK.md). Never record the secret.
10. **Grant entry (owner).** At `/apps/manage/<application-id>/grants`, grant the owner's own AccessLobby ID, then each invited person's.
11. **Hand over** the issuer, client ID, API URL and web origin to POII's owner, who sets them on POII's API and runs the brief's test plan.

Production repeats every step (1 to 11) with the production values, a new request, its own DNS record and a new secret. Never reuse the staging client or secret. Start only after AccessLobby production is verified, POII production is live, the staging test plan has passed, and the owner says yes.

## Undo

- POII: unset `POII_ACCESSLOBBY_ISSUER` and restart its API. The AccessLobby buttons disappear; password sign-in is unchanged.
- AccessLobby: suspend the application with `node dist/suspend-app.js <application-UUID> --suspend <reference>`.
- Secret only: turn Client authentication off for the client, then remove the secret from POII.

## Evidence required

Registration is not adoption. Record, per environment: the activated registry row and IAM readback; the logo on the live sign-in page; a refused token request without the secret; and POII's own staging results (link, sign-in, same `person.id` on repeat, both sign-out choices, back-channel, receipt ending, unverified email and unlinked refusals, rollback). Issue [8](https://github.com/WB-DevWorld/AccessLobby/issues/8) stays open until a real person uses POII through AccessLobby in production.

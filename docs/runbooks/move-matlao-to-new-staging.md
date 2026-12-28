# Move Matlao to the new staging, then retire the old staging

> **28 December 2026:** the old staging (`realjanelove.com` names) is stopped ([STG-002](../handoff/decisions/STG-002.md)). Matlao moved on 16 December. Of step 10, the backup and the stop are done; the copy off the server, the deletion and the DNS records are not. The text below describes the plan as it was.

Matlao's staging still signs in through the **old staging** (`accesslobby.realjanelove.com`, `iam.accesslobby.realjanelove.com`, `api.accesslobby.realjanelove.com`). The owner decided on 12 December 2026 ([GO-001](../handoff/DECISIONS_LOG.md#go-001)) that the **new staging** (`staging.accesslobby.com`, `stagingiam.accesslobby.com`, `stagingapi.accesslobby.com`) replaces it, and that the old one retires once the apps that use it have moved. No date was set and nothing has moved yet. This runbook is the order of work.

A runbook explains how to do a job. It gives no permission to do it and is no evidence that it was done. Turning the old staging off needs the owner's explicit yes.

## What does not move by itself

- **People.** The two stagings have separate databases and separate sign-in realms. An account made on the old staging does not exist on the new one, and its AccessLobby person ID and sign-in subject differ. Matlao matches people by subject and person ID, never by email (owner's report, 14 December), so a Matlao staging account linked to an old-staging person will not be found after the switch. Unless the owner chooses otherwise, testers sign up again on the new staging and Matlao's staging data that is linked to old-staging people is reset on the Matlao side.
- **Matlao's client and secret.** The new staging needs its own `matlao-staging` client, its own logo upload and a new secret. Never copy the old staging's secret.
- **Peer settings.** Matlao's own staging settings (issuer, API, web origin, client secret) are in Matlao's repository and Dokploy service, not here.

## Values

| Field | Old staging (today) | New staging |
| --- | --- | --- |
| Request page | `https://accesslobby.realjanelove.com/apps` | `https://staging.accesslobby.com/apps` |
| Issuer given to Matlao | `https://iam.accesslobby.realjanelove.com/realms/accesslobby-first-party` | `https://stagingiam.accesslobby.com/realms/accesslobby-first-party` |
| API given to Matlao | `https://api.accesslobby.realjanelove.com` | `https://stagingapi.accesslobby.com` |
| Web origin given to Matlao (for `/verify-email`) | `https://accesslobby.realjanelove.com` | `https://staging.accesslobby.com` |
| Client ID | `matlao-staging` | `matlao-staging` (same name, different realm) |
| Callback, sign-out return and back-channel URLs | Read from the old client in step 2 | Exactly the same as the old client |

## Steps

1. **Precheck the new staging realm (IAM administrator, read-only).** Revoke Refresh Token on and Max Reuse 0 ([SES-002](../handoff/DECISIONS_LOG.md#ses-002)); Remember Me on with 30 days ([SES-004](../handoff/DECISIONS_LOG.md#ses-004)); Update Email on ([EML-002](../handoff/DECISIONS_LOG.md#eml-002)); registration and email verification on together, with a test email received ([ADR 028](../adr/028-verified-email-for-open-sign-up.md)). If `PUBLIC_REGISTRATION_ENABLED` or `IAM_VERIFY_EMAIL` is not `true` in the new staging service, set both and redeploy before step 6. Record the readback.
2. **Read the old client (IAM administrator, read-only).** On the old staging, read `matlao-staging`: redirect URIs, post-logout redirect URIs, back-channel logout URL, web origins, the application's visibility and admission. Record them in [CURRENT-WORK.md](../../CURRENT-WORK.md). These are the values for step 3.
3. **Request (owner).** Sign in on the new request page, open **Developer tools** and request the application with the step 2 values. Publish the DNS proof shown on the request, then select **Verify DNS record**.
4. **Review and activate (operator).** Record a first-party review reference, then follow the [reviewed activation runner](reviewed-activation-runner.md): `--plan`, then `--activate-first-party <reference>`. The client is activated public with PKCE S256.
5. **Logo and secret.** Upload Matlao's logo from the console ([ADR 030](../adr/030-app-logos.md)). Generate a new secret on the Matlao staging server, then require it on the new client with the [client secret runbook](confidential-client-secret.md). A request without the secret must get 401.
6. **Switch Matlao (owner, Matlao side).** In Matlao's staging service set the issuer, API, web origin and new secret from the table, reset Matlao staging data linked to old-staging people (unless the owner chose otherwise), and restart. Keep the old values written down for the undo.
7. **Test on Matlao staging.** A new sign-up with email verification; sign-in showing "Sign in to Matlao" and the logo; a ticked Remember Me sign-in; renewal, and a replayed refresh token refused; both sign-out choices; sign out other devices with two browsers; one email change; closing Matlao's sign-up from the console while signed in, then reopening it. Record results.
8. **Move the other old-staging apps.** Enben ([runbook](enben-notes-staging.md)), the reference consumer ([runbook](reference-consumer-staging.md)) and any WordPress test site still pointed at the old issuer. Each gets its own client on the new staging, the same way.
9. **Point this repository's staging automation at the new staging.** A separate PR changes the old names in `.github/workflows/staging-preflight.yml`, `.github/workflows/promote-staging.yml`, `infra/operations/promote_staging.py`, `infra/scripts/pwa-staging-browser.mjs` and the current runbooks. History files keep the old names.
10. **Retire the old staging (owner's yes).** Take a final checksum-verified backup of both databases and keep it off-host for 30 days. Stop the old Dokploy service (do not delete it yet). After 14 quiet days, delete the service and its volumes, then remove the three DNS records. Record each step.

## Undo

Until step 10, the old staging keeps running unchanged. To undo the switch, put Matlao's old issuer, API, web origin and old secret back and restart Matlao's API. To remove the new client, suspend the application with `node dist/suspend-app.js <application-UUID> --suspend <reference>`.

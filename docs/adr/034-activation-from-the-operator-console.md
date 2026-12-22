# ADR 034 — Activating apps from the operator console

Status: **Requested by the owner, implemented — 17 December 2026.** Written against main `8b94bf3`. Builds on [ADR 016](016-operator-controls-and-activation-jobs.md) (activation jobs and the private worker) and the [reviewed activation runner](../runbooks/reviewed-activation-runner.md). Migration `028_activation_automation.sql` (renumbered from 026 after main took 026 and 027).

## Owner request

On 17 December 2026, after the DonLoft staging job sat queued because nobody had run the private runner on the server, the owner wrote that not every operator will have server access, asked that activation be started directly from the operator console, and that the whole activation workflow be self-contained in the console "with the necessary server-side credentials handled securely in the background". She suggested reading the Keycloak admin password from the AccessLobby environment in Dokploy. She agreed instead to a private worker with its own narrow account, as recorded below.

## In plain English

- An application operator reviews an app and presses **Queue activation**, as before. That is now the last step a person takes.
- A small **activation worker** runs all the time next to the API, with no web address and no port. Every 15 seconds it looks for queued jobs and runs them with exactly the same checks as before: current independent approval, the requester's and reviewer's current authority, a fresh DNS proof check, the exact reviewed client settings, a readback of the created client, and one database commit that activates the app and closes the job.
- The worker signs in to Keycloak with **its own service account** in the AccessLobby realm, not the Keycloak admin password. That account can manage clients and the realm settings that client protocol mappers need, in this realm only. Its tokens last two minutes and cannot be refreshed.
- The **activation jobs page** shows whether automatic activation is on, what the worker is doing (idle, activating, hourly limit reached, not set up, cannot reach the sign-in service, not running) and when it last checked in. An application operator can turn it off at once, or on again with a fresh second sign-in step.
- Every automatic run is in the operator history (`application.activation_job.automatic_run`), next to the existing queued, succeeded and failed records. Switch changes are recorded too.

## Decision

1. **Separate service, same code.** `activation-worker` in `compose.dokploy.yaml` runs `node dist/activation-service.js` from the API image. It calls the unchanged `runActivationJob` and `provisionApp` (their compiled hashes stay pinned, so the private runner keeps working). It is on the internal `backend` network with the identity database and IAM, plus its own outbound bridge `activation-egress` for DNS proof lookups. It has no domain, no published port and is not on the shared proxy network. The runtime inspector fails a deployment where anything else joins that bridge.
2. **Narrow, standing credential.** `iam-config` (which already holds the IAM admin password) creates or updates the confidential client `accesslobby-activation-worker` from a secret the migration job makes and keeps on a private volume ([ACT-002](../handoff/DECISIONS_LOG.md#act-002)): service account only, no browser or password flows, `fullScopeAllowed=false`, scopes `roles` and `kc-admin-api`, 120-second tokens without refresh, and exactly the realm-management roles `manage-clients`, `manage-realm`, `query-clients` and `view-clients` (the same set the reviewed runner's temporary client gets; Keycloak 26.8.2 needs `manage-realm` for protocol mapper writes). Any other realm-management role on the account is removed, and the deployment fails if it stays. With no secret, the client is switched off. Only `iam-config` and the worker mount the volume (read-only), never the public API.
3. **Token checked before use.** Before claiming a job the worker signs in and verifies the token against the realm's keys: issuer, admin audience, `azp`, lifetime at most five minutes, no refresh token and exactly the four roles. If sign-in or the check fails, nothing is claimed and no attempt is spent; the console shows "Cannot reach the sign-in service".
4. **Guardrails.** An on/off switch (`activation_automation_setting`, default on) checked before every job; a jobs-per-hour limit (`ACTIVATION_WORKER_MAX_JOBS_PER_HOUR`, default 6, 1 to 60) counted from the worker's own audit records; one job at a time; the existing five-attempt cap and lease. Failed jobs are not retried automatically: the operator presses Retry when the console offers it.
5. **One page call.** The jobs list answer carries the automation view, so the page still makes one API call (API-001). Changing the switch is `POST /v1/admin/activation-automation` (application operators; turning on needs step-up, turning off does not, so it can be used as an emergency stop).

## Alternatives

- **Keycloak admin password in the API's environment** (the owner's first idea). Refused: the API is the internet-facing part. A bug there would hand over every client and account in every realm, and the master password would be readable to anyone with Dokploy access to the API service. ADR 016 deliberately keeps IAM power out of the public API.
- **The API asks the worker over HTTP.** Not needed: the database queue already is the request, and a port would be one more thing to protect.
- **A temporary client per job, as the private runner does.** Needs an admin session to create it, which is the credential we are avoiding.
- **Fine-grained admin permissions limited to new clients.** Not available for this use in the pinned Keycloak without enabling preview features.

## Risks and reversal

- The worker holds a **standing** credential instead of a 90-second temporary one. Its powers are realm-wide for clients and realm settings in the AccessLobby realm. It is kept narrow, unexposed, short-lived per token and audited. Rotate it by changing the secret in Dokploy and redeploying.
- The existing manual runner must not run while automatic activation is on (its serialized-execution acknowledgement). Turn automatic activation off first.
- Reverse: turn automatic activation off in the console (immediate), or set `ACTIVATION_WORKER_ENABLED=false` and redeploy (the secret is removed and the client switched off), or deploy the previous release (the table is ignored and no worker runs).

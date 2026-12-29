# Go live on accesslobby.com: new staging, then production

**Prepared procedure, 12 December 2026. Nothing here has been run.** It follows the owner's decisions of 12 December 2026 ([GO-001](../handoff/DECISIONS_LOG.md#go-001)). Following it needs separate evidence for each step (see [AGENTS.md](../../AGENTS.md)). A runbook gives no permission to operate a host.

Steps marked **[OWNER]** need the owner: a Dokploy or DNS login, a secret, or an approval. An agent can prepare or check everything else, but only if it has been given access.

## 1. What goes where

| | New staging | Production |
| --- | --- | --- |
| Web (`web`, container port 3000) | `https://staging.accesslobby.com` | `https://app.accesslobby.com` |
| Keycloak issuer host (`iam-gateway`, container port 8080) | `https://stagingiam.accesslobby.com` | `https://accounts.accesslobby.com` |
| API (`api`, container port 3001) | `https://stagingapi.accesslobby.com` | `https://api.accesslobby.com` |
| Host | The existing staging host, as a **new** Dokploy Compose service. Old staging (realjanelove.com names) was stopped on 28 December 2026 ([STG-002](../handoff/decisions/STG-002.md)). | For the pilot, its own OVHcloud Public Cloud d2-8 instance, added as a remote server of the existing Dokploy panel ([HOST-001](../handoff/DECISIONS_LOG.md#host-001)). Originally the shared business host ([GO-001](../handoff/DECISIONS_LOG.md#go-001)). |
| Compose file | `./compose.dokploy.yaml` | `./compose.dokploy.yaml` (same file, different environment values) |

The issuer is the Keycloak host plus `/realms/accesslobby-first-party`. Production and staging never share secrets, databases, volumes, realms, test accounts or backups.

`infra/compose.production.yaml` is **not** used for these services. It has no IAM gateway and publishes loopback ports. The root `compose.dokploy.yaml` keeps Keycloak private behind the gateway. The gateway allows only `/realms/accesslobby-first-party/` and `/resources/`, so `/admin`, `/realms/master` and the management port are never public.

## 2. Resource limits on a shared host

Every service in `compose.dokploy.yaml` has a memory limit, an equal `memswap_limit` (so it cannot use swap) and a CPU limit. If a container goes over its memory limit, Docker kills and restarts only that container. Other apps on the host are not touched. CI enforces these values (`ci.yml`, step "Validate Dokploy Compose configuration").

| Service | Memory | CPUs | Why |
| --- | --- | --- | --- |
| `iam` (Keycloak 26.8.2) | 2 GiB | 2.0 | `JAVA_OPTS_KC_HEAP` pins Keycloak's own container default: heap at most 70% of the limit, about 1.4 GiB. That leaves about 600 MiB for metaspace, threads and buffers, so the heap stays below the limit. Keycloak's operator also defaults to a 2 GiB limit. CPU is for startup and password hashing. |
| `iam-db` (PostgreSQL 17) | 768 MiB | 1.0 | Default `shared_buffers` (128 MiB) plus headroom for Keycloak's connection pool. |
| `identity-db` (PostgreSQL 17) | 512 MiB | 1.0 | Small identity schema. The API pool is small. |
| `api` (NestJS) | 512 MiB | 1.0 | A single Node process. Normal use is well under 256 MiB. |
| `web` (Next.js) | 512 MiB | 1.0 | A single Node process for server rendering. |
| `iam-gateway` (nginx) | 128 MiB | 0.5 | Reverse proxy only. |
| `activation-worker` (Node, ADR 034) | 128 MiB | 0.25 | Checks the activation queue every 15 seconds and runs at most one job at a time. |
| `mail-worker` (Node, ADR 037) | 128 MiB | 0.25 | Looks for a waiting invitation email every 10 seconds and sends one at a time. |
| `description-writer` (Node, DIR-002) | 256 MiB | 0.25 | Looks for a listed app without a long description every 30 seconds and writes one at a time. |
| `iam-config` (one-shot kcadm JVM) | 512 MiB | 1.0 | Runs and exits on each deploy. |
| `migrate` (one-shot Node) | 256 MiB | 0.5 | Runs and exits on each deploy. |

The nine long-running services can use at most 4992 MiB (about 4.9 GiB). On a host with about 8 GB, that leaves at least 2.7 GB for the operating system, Dokploy, Traefik and the other business apps, even in the worst case. Normal use is about 1.5–2 GiB. CPU limits are caps, not reservations. If Keycloak needs more memory, raise its limit **and** check the host budget. Never raise the heap percentage instead. Before the first production deploy, check the host's free memory and the other apps' use **[OWNER]**.

## 3. Environment values (Dokploy → service → Environment)

Each environment gets its own values. **S** marks a secret: generate it fresh, keep it only in Dokploy and the owner's password manager, and never put it in Git, chat, issues or logs.

| Name | S | New staging | Production |
| --- | --- | --- | --- |
| `IAM_DB_PASSWORD` | S | `openssl rand -hex 32` | own value, same recipe |
| `IDENTITY_DB_PASSWORD` | S | `openssl rand -hex 32` (hex only, because it is placed inside a URL) | own value |
| `API_DATABASE_URL` | S | leave unset; the API uses the least-privilege role that `migrate` creates by itself ([SEC-004](../handoff/DECISIONS_LOG.md#sec-004)). Only for an emergency override | unset |
| `IAM_ADMIN_USERNAME` | S | private admin name | own value |
| `IAM_ADMIN_PASSWORD` | S | long random | own value |
| `SESSION_SECRET` | S | 32 random bytes, base64url | own value |
| `IAM_PUBLIC_ORIGIN` | | `https://stagingiam.accesslobby.com` | `https://accounts.accesslobby.com` |
| `OIDC_ISSUER` | | `https://stagingiam.accesslobby.com/realms/accesslobby-first-party` | `https://accounts.accesslobby.com/realms/accesslobby-first-party` |
| `WEB_BASE_URL` | | `https://staging.accesslobby.com` | `https://app.accesslobby.com` |
| `ALLOWED_CLIENT_IDS` | | `accesslobby-web` | `accesslobby-web` |
| `IAM_IMAGE`, `IAM_GATEWAY_IMAGE`, `API_IMAGE`, `WEB_IMAGE` | | `ghcr.io/...@sha256:...` from one successful publisher run (section 4) | the digests accepted on staging |
| `GIT_SHA` | | full source SHA of that publisher run | same |
| `PUBLIC_REGISTRATION_ENABLED` | | `false` (until section 8) | `false` (until section 8) |
| `IAM_VERIFY_EMAIL` | | `false` (until section 8) | `false` (until section 8) |
| `IAM_RESET_PASSWORD_ENABLED` | | `false` (until section 8) | `false` (until section 8) |
| `IAM_TERMS_ACCEPTANCE_REQUIRED` | | `false` until the reviewed legal pages are hosted and saved at `/admin/legal` | same |
| `WEB_SEARCH_INDEXING` | | unset (staging stays out of search) | `allow` once the owner wants the public pages in search results ([SEO-001](../handoff/DECISIONS_LOG.md#seo-001)) |
| `OPERATOR_MFA_REQUIRED` | | explicit `true` or `false` | explicit `true` or `false` |
| `IAM_ACCESS_TOKEN_LIFESPAN` | | `900` (optional, default) | `900` |
| `ACTIVATION_WORKER_ENABLED` | | leave unset (on). The deploy makes the activation worker's own credential ([ADR 034](../adr/034-activation-from-the-operator-console.md)); nothing to copy. `false` removes it and the console says "Not set up". | leave unset |
| `ACTIVATION_WORKER_MAX_JOBS_PER_HOUR` | | `6` (optional, default; 1 to 60) | `6` |
| `MAIL_SMTP_HOST`, `MAIL_SMTP_USERNAME`, `MAIL_FROM` | | unset until section 8, step 6 | own values |
| `MAIL_SMTP_PASSWORD` | S | unset until section 8, step 6 | own value |
| `MAIL_SMTP_PORT`, `MAIL_MAX_PER_HOUR` | | `587` and `60` (optional, defaults) | same |
| `ANTHROPIC_API_KEY` | S | unset until the owner makes a key ([DIR-002](../handoff/decisions/DIR-002.md)). Reaches only the `description-writer` service; without it no long description is written. | own key |
| `DESCRIPTION_WRITER_MAX_PER_DAY` | | `3` (optional, default; 0 to 500). The monthly limit is at `/admin/ai` and, as a second stop, in the Claude Console. | `3` |
| `WRITER_EGRESS_SUBNET` | | `10.213.47.0/28` (optional, default). Set another free private range if this one is used on the server, or for a second copy on one server. | `10.213.47.0/28` |
| `ARCHIVE_*` (six values), `DATABASE_IMAGE` | S | unset. They switch on [going back to a chosen minute](three-server-production.md#on-one-server) | own values, with the owner's yes |
| `ARCHIVE_EGRESS_SUBNET` | | `10.213.53.0/28` (optional, default). As `WRITER_EGRESS_SUBNET`. | `10.213.53.0/28` |

Write each value unquoted on its own line. The promotion adapter refuses duplicate, multi-line or missing pin values, and needs all four policy switches set explicitly. Keycloak's own SMTP details are **not** environment values: they are set only in Keycloak (section 8). The `MAIL_*` values reach only the `mail-worker` service.

## 4. Choose the release

1. Choose a main commit whose `CI` and `Publish immutable images` runs both succeeded. Download that run's `accesslobby-published-release-identity-<attempt>` artifact. It lists the five audited `sha256` references and `auditPassed: true`. Use only those digests, never `latest`. Record the run ID, attempt and source SHA. The same set is later promoted to production.
2. The Keycloak image must be the official-image build that `compose.dokploy.yaml` starts with `--optimized` (see [the IAM plan](iam-official-image-staging-plan.md)).

## 5. New staging on the accesslobby.com names

1. **[OWNER] DNS.** Create `staging`, `stagingiam` and `stagingapi` records under `accesslobby.com`, pointing to the staging host. If a CDN proxy is used, keep it in DNS-only mode until Let's Encrypt has issued certificates.
2. **[OWNER] Backup before deploying.** On the staging host, take a fresh off-host backup of the old staging `iam-db` and `identity-db`, and of the Dokploy configuration, using the existing backup route ([production-operations.md](production-operations.md), [recovery.md](recovery.md)). The new service shares this host, so a mistake could affect the old one. Record each backup's time and checksum privately.
3. **[OWNER] Create the service.** In Dokploy, create a new project or environment, for example "AccessLobby staging (accesslobby.com)". Add a **Compose** service of type Docker Compose with source `WB-DevWorld/AccessLobby`, the release source SHA or a tag at it, and Compose path `./compose.dokploy.yaml`. Leave Isolated Deployment **off**, Auto Deploy **off** and per-service network selections empty. Enter the section 3 environment.
4. **Render the realm.** Run this on a workstation, not in Git:

   ```sh
   WEB_BASE_URL=https://staging.accesslobby.com API_PUBLIC_ORIGIN=https://stagingapi.accesslobby.com \
     python3 infra/scripts/render-realm.py
   ```

   Review `infra/keycloak/generated/accesslobby-first-party-realm.json`. Check that the redirect is `https://staging.accesslobby.com/auth/callback` and the backchannel logout is `https://stagingapi.accesslobby.com/v1/backchannel-logout`. **[OWNER]** In Dokploy → service → Advanced → Mounts, add a **file mount** at `keycloak-import/accesslobby-first-party-realm.json` with that content. Compose reads it from `../files/keycloak-import`. Do not commit the file. The import only runs on an empty IAM database. Later changes need a reviewed `kcadm` update.
5. **[OWNER] Domains** (Dokploy → service → Domains, HTTPS with Let's Encrypt, Path `/`, Strip Path off):
   - `staging.accesslobby.com` → service `web`, port `3000`
   - `stagingapi.accesslobby.com` → service `api`, port `3001`
   - `stagingiam.accesslobby.com` → service `iam-gateway`, port `8080`

   Never add a domain for `iam`, `iam-db`, `identity-db`, `migrate` or `iam-config`.
6. **Preview Compose before deploying.** Only `web`, `api` and `iam-gateway` may join `dokploy-network`. `iam` has exactly `backend`, `iam-edge` and `iam-egress`. Only `iam-gateway` and `api` join the internal `registration-gate`. No service publishes host ports. Every service shows `mem_limit`, `memswap_limit` and `cpus`. If the preview is different, stop.
7. **[OWNER] Deploy.** In order: databases become healthy, `iam` becomes healthy, `iam-config` exits 0, `migrate` exits 0, `iam-gateway` becomes healthy, then `api` becomes healthy, then `web`. Each long-running service has a health check, and Traefik routes only to healthy containers, so a domain can answer 404 for a few seconds while its new container starts. A container that stays `unhealthy` is the first thing to read: `docker inspect --format '{{json .State.Health}}' <container>`.
8. **Smoke tests**, from any machine, with no credentials:

   ```sh
   python3 infra/scripts/staging_preflight.py --web-origin https://staging.accesslobby.com \
     --api-origin https://stagingapi.accesslobby.com \
     --issuer https://stagingiam.accesslobby.com/realms/accesslobby-first-party \
     --expected-sha <GIT_SHA> --output /tmp/staging-accesslobby-com.json
   python3 infra/scripts/pwa_staging_preflight.py --web-origin https://staging.accesslobby.com \
     --expected-web-sha <GIT_SHA> --output /tmp/staging-accesslobby-com-pwa.json
   ```

   These check discovery and the issuer, JWKS, `/health/live`, `/health/ready`, `401` from `/v1/me`, gateway denial of `/admin`, `/realms/master`, `/metrics`, `/health` and `/`, and the PWA assets. You can also run the **Public staging preflight** workflow. Then **[OWNER]**: create one test person in the realm through the private admin route, sign in at `https://staging.accesslobby.com`, open the account page, and sign out. Signing back in must ask for credentials again. Record the pass or failure, without the account details.
9. Continue with sections 8 and 9 for staging. Production starts only after staging passes sections 5, 8 and 9.

Automated staging promotion (`promote-staging.yml`) is still enrolled for the **old** staging service and its origins. It is switched off. Move it to the new service only after old staging retires: change the staging target in `infra/operations/promote_staging.py`, run a new enrollment snapshot, and get it reviewed in a separate PR.

## 6. Production

**Own d2-8 host (HOST-001).** Before step 1: order the instance in a region other than the backup bucket's (GRA), on Ubuntu 24.04 with an SSH key. Add a 2 GB swap file, Docker log rotation and a monthly `docker image prune`, because the disk is 50 GB. In the existing Dokploy panel, add it under Remote Servers with a dedicated SSH key and let Dokploy set it up (Docker and Traefik run on the d2-8; the panel stays on the shared host), as was done for Nextcloud. In step 3, create the production Compose service with this server selected. Allow 80 and 443 only from Cloudflare, and SSH only from the shared host and the owner's addresses. Then point the DNS in step 1 at this server. Step 2's backup of other apps does not apply, because nothing else runs on it. Section 2's caps leave about 1.7 GiB of the d2-8's memory free in the worst case. Watch CPU steal and Keycloak startup time, and move to a stronger tier before public sign-up.

1. **[OWNER] DNS.** Create `app`, `accounts` and `api` records under `accesslobby.com`, pointing to the shared production host.
2. **[OWNER] Backup before deploying.** Take a fresh backup or provider snapshot of the shared host's Dokploy configuration and of the other business apps' data. The first AccessLobby deploy changes a host that already runs them. Confirm free memory against the section 2 budget.
3. **[OWNER] Create the service** as in 5.3, in a separate Dokploy project, for example "AccessLobby production". Enter the production column of section 3. Generate new secrets: never copy them from staging.
4. **Render the realm** with `WEB_BASE_URL=https://app.accesslobby.com API_PUBLIC_ORIGIN=https://api.accesslobby.com` and review it as in 5.4. **[OWNER]** Add it as the file mount.
5. **[OWNER] Domains:** `app.accesslobby.com` → `web:3000`, `api.accesslobby.com` → `api:3001`, `accounts.accesslobby.com` → `iam-gateway:8080`. HTTPS only, as in 5.5.
6. Preview Compose as in 5.6.
7. **[OWNER] First deploy**, using the same digests and `GIT_SHA` that passed staging. The first install is manual through Dokploy. Before every manual deploy, including later ones, check that the Containers tab lists no name starting with 12 characters and an underscore: [remove such leftovers first](staging-auto-promotion.md). The promotion workflow (section 10) handles later API/web releases once the service is enrolled. **Deploy or Rebuild:** the production service follows `main`, so **Deploy** fetches today's Compose file from main, which must match the images. To change only an image of the installed release, change its value and press **Rebuild**, which uses the files already on the server. Either one can restart every service: announce about two minutes without sign-in ([REL-006](../handoff/decisions/REL-006.md)).
8. **Smoke tests.** Run the **Promote audited production application** workflow with the publisher run, attempt and source SHA, and with `smoke_only` set to true. Nothing is installed and no approval is needed. Or run the two section 5.8 commands with the production origins. **[OWNER]** Then sign in, view the account page and sign out at `https://app.accesslobby.com` with a private test account.
9. Sections 8 and 9 for production.

**The short address.** Since 26 December 2026, `accesslobby.com` and `www.accesslobby.com` go to `https://app.accesslobby.com` with the same path and question part, as the owner decided. It is a temporary redirect (302), because a WordPress marketing site will come to that address and browsers remember a permanent one. It is made in Cloudflare only:

- one rule under **Rules → Redirect Rules**, for exactly those two names;
- two proxied `A` records, `@` and `www`, with the placeholder address `192.0.2.1`. No server answers there: without the rule, both names show a Cloudflare error.

When the marketing site is ready, point the two records at its server, check that server, and then delete the rule. To undo it without a new site, delete the rule and both records. Leave the mail records on `accesslobby.com` alone (MX, SPF, site verification and `_dmarc`).

## 7. Rollback

- **A first deploy fails** (new service, nothing depends on it yet): **[OWNER]** stop the service in Dokploy and remove its domains. Other apps on the host are not affected. Keep the volumes for diagnosis. Delete them only with a recorded decision. No data needs restoring.
- **A later API/web release fails:** put back the previous `API_IMAGE`, `WEB_IMAGE` and `GIT_SHA` (recorded in the promotion journal or in Dokploy's deployment history), but only if the new migrations are compatible with the previous binary. Otherwise use a forward fix, or a verified restore of both databases with an explicit data-loss decision ([recovery.md](recovery.md)). Never downgrade a migrated database in place.
- **Before installing or returning to a release without [REL-007](../handoff/decisions/REL-007.md)** (every release before it): run `SELECT count(*) FROM account_security_events WHERE action = 'other_devices_signed_out';` in the identity database. If it is not 0, that release's migration job stops with `23514`, and the API and the website do not start. After a fresh backup, and with the owner's yes, remove those records first (`DELETE` with the same condition). They only show in the person's own 30-day security history; the sign-outs themselves stay in force.
- **Keycloak image change:** follow the [IAM rollback section](iam-official-image-staging-plan.md#rollback).
- **Mail switches cause problems:** set the three switches back to `false` and redeploy. `iam-config` applies them again on every deploy.

## 8. Mail (Forward Email), then enable sign-up, verification and reset

Do this separately for each environment, with a sender mailbox for that environment.

1. **[OWNER]** In Forward Email, create or confirm the sender alias and an SMTP password for the `accesslobby.com` domain. DNS needs SPF, DKIM and the return-path record that Forward Email lists. DMARC is recommended. Keep the password in the password manager only.
2. **[OWNER] Set Keycloak SMTP.** Use the private admin route: [private IAM console](private-iam-console.md) → realm `accesslobby-first-party` → Realm settings → Email. Or use a shell in the running `iam` container (Dokploy container terminal or `docker exec`). With the shell, the password is typed, not stored in history or passed as an argument:

   ```sh
   KC=/opt/keycloak/bin/kcadm.sh CFG=$(mktemp -d)/kcadm.config
   $KC config credentials --config "$CFG" --server http://localhost:8080 --realm master --user "$KC_BOOTSTRAP_ADMIN_USERNAME"   # prompts for the password
   read -r -s -p 'SMTP password: ' P; echo
   $KC update realms/accesslobby-first-party --config "$CFG" -f - <<EOF
   {"smtpServer":{"host":"smtp.forwardemail.net","port":"587","starttls":"true","ssl":"false","auth":"true",
    "user":"<sender address>","password":"$P","from":"<sender address>","fromDisplayName":"AccessLobby"}}
   EOF
   unset P
   ```

   Settings: host `smtp.forwardemail.net`, port `587`, STARTTLS on, SSL off, authentication on.
3. **[OWNER] Real mail test.** Create a test user in `accesslobby-first-party` with a mailbox the owner can read. Send it a verification email: in the console, Users → user → Credentials → Credential reset → Verify Email. In the CLI: `$KC update users/<id>/execute-actions-email --config "$CFG" -r accesslobby-first-party -b '["VERIFY_EMAIL"]'`. **Pass** means the message arrives (not in spam), shows the AccessLobby sender, and its link opens on the right issuer host and completes verification. Then `rm -rf "$(dirname "$CFG")"`. If it fails, stop here. Leave the switches off and check the Keycloak logs and Forward Email logs.
4. **[OWNER] Enable the switches** only after step 3 passes. In Dokploy, set `PUBLIC_REGISTRATION_ENABLED=true`, `IAM_VERIFY_EMAIL=true` and `IAM_RESET_PASSWORD_ENABLED=true`, then redeploy. `iam-config` reconciles the realm.
5. **Journey test:** register a new account from the web app, receive and follow the verification email, sign in, sign out, request a password reset, set a new password, and sign in again. Also run the smoke command from 5.8 with `--check-auth-pages`, which needs registration to be on. If any step fails, go back to step 4 with `false` values.
6. **[OWNER] Invitation emails** ([ADR 037](../adr/037-private-mail-worker.md)). Until this is done, an organization's email invitations still work, but their links are shared by hand. In Dokploy, open the AccessLobby service → Environment and add the values below, then redeploy. They can be the same Forward Email account as in step 2. A separate alias with its own password is better, because it can be stopped without stopping sign-in emails.

   ```
   MAIL_SMTP_HOST=smtp.forwardemail.net
   MAIL_SMTP_USERNAME=<sender address>
   MAIL_SMTP_PASSWORD=<its SMTP password>
   MAIL_FROM=<sender address>
   ```

   Then invite an address the owner can read from an organization's page. **Pass** means the page says "We sent the email" and the message arrives. If the page says the email is still waiting after two minutes, read the `mail-worker` log: `mail_unavailable` means the host, user name or password was refused. Set all four values or none: with only some of them the service stops and its log names what is missing. To stop these emails, remove the four values and redeploy.

## 9. Off-host backups and a restore test

1. **[OWNER]** Configure scheduled, encrypted, off-host backups of `iam-db` and `identity-db` for this environment. Use either Dokploy's backup settings to the existing S3-compatible destination, under a prefix just for this environment, or the [backup jobs](production-operations.md). Also back up Dokploy's own configuration. Never put bucket names, keys or prefixes in Git.
2. Wait for one scheduled run of each. Confirm the objects exist off-host and have a non-zero size and a checksum.
3. **Restore test** ([recovery.md](recovery.md)): restore both dumps into isolated empty databases with no public route. Start the same pinned IAM and API against them, and check person and link counts, the issuer, and a test sign-in. Record the date, backup times, duration and result privately, with a safe reference in `CURRENT-WORK.md`. Production is not "live" until this has passed once.

### A full release by hand

Production was moved this way on 28 December 2026 ([REL-007](../handoff/decisions/REL-007.md)), away for 69 seconds. The workflow in section 10 changes only the API and website images, so it does not fit a release that also changes the sign-in service, the gateway or the Compose file. **[OWNER]** Each release needs the owner's yes.

1. Install the release on staging and check it. Hold the merge queue: the production service deploys from `main`, so `main` must still be exactly the release commit when you press Deploy.
2. On the server, download the release's images first, and run its `migrate` and `iam-config` jobs on a restored copy of production's own databases, on a network of their own. Compare every table's row count. Remove the copy.
3. Check section 7's count, the leftover container names and the free memory and disk. Dump both databases, test each dump with `pg_restore --list`, and keep a copy of the service's code folder with its `.env`. This is the way back.
4. In Dokploy → Environment, change the four image digests and `GIT_SHA`, and save. The editor is locked until its eye button shows the values: **take no screenshot and don't scroll with an automated browser while they show**, because that also returns a picture.
5. Press **Deploy** once. Use **Rebuild** instead when you change a value within the release that is already installed: Deploy would fetch today's `main`.
6. Check the containers and digests, the exit codes of `migrate` and `iam-config`, the row counts, `/health/ready`, a real sign-in on the website and one in a connected app. Give the [holding page](holding-page.md) the new gateway image.

## 10. Later production releases (workflow)

`.github/workflows/promote-production.yml` is manual only. It runs `infra/scripts/staging_candidate.py` and `infra/operations/promote_staging.py --target production`, the same checks as staging.

1. `candidate` (hosted): the publisher run must be a successful `publish.yml` run on main for `expected_source`, and main must contain that commit. It verifies the release identity, the tree and all five audited image references.
2. `pin` (hosted): creates the `accesslobby-production-<sha>` tag that Dokploy deploys from.
3. `install` (private runner, environment **`accesslobby-production`**): waits for the required reviewer, then rechecks everything. It changes only `GIT_SHA`, `API_IMAGE` and `WEB_IMAGE` in the enrolled production service, queues one deployment, and reads back the running containers. It writes a receipt. The IAM, gateway and database images are kept as enrolled.
4. `smoke` (hosted): the public checks against `app`, `api` and `accounts.accesslobby.com`, with the expected SHA.

One-time setup, all **[OWNER]**:

- Repository Settings → Environments → **New environment `accesslobby-production`**. Add **Required reviewers** (the owner), turn on "Prevent self-review" if others can dispatch, and limit deployment branches to `main`. Without a required reviewer, the workflow would deploy as soon as it is dispatched, so this rule must exist before the switch below is turned on.
- In that environment: secret `DOKPLOY_API_KEY`, a production-only Dokploy key limited to the production service; variables `DOKPLOY_ORIGIN`, `DOKPLOY_PRODUCTION_COMPOSE_ID` and `ACCESSLOBBY_PRODUCTION_POLICY` (path of the private policy file on the runner).
- A self-hosted runner in group `accesslobby-production-deployment` with label `accesslobby-private-production`. It needs Docker read access on the production host (the same interface as [staging](staging-auto-promotion.md#enroll-the-existing-target)) and a private state directory.
- A tag ruleset protecting `refs/tags/accesslobby-production-*` from updates and deletion.
- Enrollment: on the runner, run `python3 infra/operations/promote_staging.py --target production --snapshot-enrollment /private/production-policy.json` with the protected values in the environment. Review the `appName`, then fill in `stateDirectory`, `docker`, `qualifiedSource` (the SHA accepted on staging), and the recovery and compatibility evidence with their SHA-256 values. The approval document uses contract `accesslobby.production-qualification.v1` and target `production`, and is otherwise in the [staging format](staging-delivery-workflow.md#bind-approval-to-the-rehearsal).
- Only then set the **repository** variable `ACCESSLOBBY_PRODUCTION_CD_ENABLED=true`. If it is unset or `false`, only `candidate` and `smoke_only` runs can happen.

Nothing runs on push, and production is never reached from the staging workflow.

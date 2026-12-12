# Staging plan: retained Keycloak 26.7.4 to the official 26.8.2 image

> **Nothing in this pull request deploys anything.** This is a written plan for
> the owner or the staging operator. Merging the source change does not change
> staging, production, any database, any IAM setting or any consumer. Each step
> below is a deliberate action by an authorized person, with their own
> evidence. A handoff or merge grants no deployment permission.

Owner decision, 11 December 2026: prepare the official-image change and the
gateway block on a branch, with a staging plan; the owner deploys nothing from
this change. This plan reverses the earlier owned source-build direction (the
`26.8.2-accesslobby.guava1` derivative) and the "no scanner waivers" policy.
See [what is lost](#what-this-change-gives-up).

## What changes and what does not

| Changes when you follow this plan | Does not change |
| --- | --- |
| The `iam` and `iam-config` containers run the AccessLobby IAM image built from the official `quay.io/keycloak/keycloak` 26.8.2 image (theme plus `kc.sh build` for PostgreSQL, health and metrics). | The public issuer URL, realm name, clients, redirect URIs, signing keys, users, credentials and the durable AccessLobby person IDs. |
| Keycloak starts with `start --optimized --import-realm` and a 2 GiB container memory limit (heap about 1.4 GiB). | API, web, migrations, both databases' engines (PostgreSQL 17), the reference consumer, Enben, WordPress sites and their plugin settings. |
| Keycloak migrates the IAM database schema from 26.7.4 to 26.8.2 on first start. **This is one-way.** | The identity (AccessLobby) database. It is not migrated by this step, but back it up with the IAM database so the pair stays consistent. |
| Optionally, a new gateway image refuses SAML, dynamic client registration and broker paths and passes the real client address to Keycloak. | The private IAM console route, operator grants, MFA enforcement setting (`OPERATOR_MFA_REQUIRED`), SMTP settings, Dokploy domains and networks. |

## Prerequisites (all must be true before the window)

1. **Source accepted.** The pull request is merged to main with green `verify`,
   `iam-smoke` and `Keycloak theme` checks on the final revision. Record the
   main commit.
2. **Images published and recorded.** From the main run, record the exact
   digests: `ghcr.io/wb-devworld/accesslobby-iam@sha256:…` from *Publish
   immutable IAM image*, and the gateway digest from *Publish immutable
   images* if you also take the gateway step. Use digests only, never tags.
   Check that the IAM digest's audit report (`auditExceptions`) lists only
   owner-approved exceptions (no `owner approval pending`).
3. **Current state recorded.** Write down the current Dokploy values of
   `IAM_IMAGE` (the retained 26.7.4 image) and `IAM_GATEWAY_IMAGE`, the running
   container image IDs, the compose source revision Dokploy deploys from, and
   whether Git auto-deploy is on. Keep these as the rollback set.
4. **Auto-deploy and the new compose command.** The new `compose.dokploy.yaml`
   starts IAM with `--optimized`. Keycloak 26 refuses to start an image whose
   build options differ, so the retained 26.7.4 image will **not start** with
   the new compose file. Until the IAM image is switched, do not redeploy the
   staging compose from a revision that contains this change while
   `IAM_IMAGE` still names the 26.7.4 image. Turn Git auto-deploy off (or
   confirm it is off) before merging.
5. **Fresh backups with a verified restore.** Within the window, stop nothing
   yet and take new backups of **both** databases (IAM `keycloak` and identity
   `accesslobby`) using the existing procedure in the
   [recovery runbook](recovery.md). Restore each into an isolated, disposable
   PostgreSQL 17 container and check that table counts match and the restore
   completes without error. Store the backups off-host. Record time, sizes and
   SHA-256 of the archives. Do not proceed without a verified pair.
6. **Engine-specific checks.** Read the [IAM upgrade notes](iam-security-upgrade.md)
   for 26.8.2 behaviour that still applies to the official image: the private
   provisioning helper needs the `selected` (26.8.2) profile of the
   [reviewed activation runner](reviewed-activation-runner.md); 26.8.2 refuses
   a copied MFA browser flow whose primary is still top-level; mandatory
   STARTTLS when STARTTLS is enabled (fixed since 26.8.1). If privileged MFA
   or a copied flow exists in staging, inspect it through the protected
   operator route first.
7. **Maintenance window.** Announce a short window (plan 30 minutes). New
   sign-ins and token refreshes fail while IAM restarts and migrates; existing
   application sessions continue until their own expiry. Pick a time with no
   activation jobs running.

## Steps

Perform these in Dokploy for the staging compose service only.

1. **(Optional, independent) Gateway first.** The gateway change works with
   either engine. Set `IAM_GATEWAY_IMAGE` to the new gateway digest and
   redeploy only `iam-gateway`. Check [verification](#verification) items 1, 6
   and 7. Rolling it back is a pin change with no data impact.
2. **Quiesce.** Confirm no activation job is leased. Optionally stop `iam` so
   no writes happen between the backup and the upgrade; if you stop it, take
   the IAM database backup after it stopped (prerequisite 5 then applies to
   that backup).
3. **Pin the new IAM image.** In the protected Dokploy environment set
   `IAM_IMAGE=ghcr.io/wb-devworld/accesslobby-iam@sha256:<recorded digest>`.
   Leave every other variable as it is.
4. **Use the matching compose revision.** Point the staging compose source at
   the merged main revision recorded in prerequisite 1 (or later, if it
   contains nothing else unqualified).
5. **Redeploy only IAM services.** Redeploy `iam`, then `iam-config` (it runs
   `reconcile-realm.sh` with `kcadm.sh` from the same image and must exit 0),
   then `iam-gateway` if its pin changed. Do not recreate `iam-db`,
   `identity-db`, `api`, `web` or `migrate`.
6. **Watch the first start.** In the `iam` logs expect the Liquibase schema
   update from 26.7.4 to 26.8.2, then `Keycloak 26.8.2 ... started`. Expect no
   "build time options have values that differ" error and no out-of-memory
   restart. `iam-config` must print `Realm reconciled: theme=accesslobby ...`.
   Watch container memory: it should settle well below the 2 GiB limit.

If any step fails, stop and go to [rollback](#rollback). Do not retry a
migration against a partly migrated database without deciding on rollback.

## Verification

Run these from outside the host unless noted. Record UTC time, result and the
exact request for each.

1. **Discovery.** `GET https://<iam host>/realms/accesslobby-first-party/.well-known/openid-configuration`
   returns 200, `issuer` is exactly the unchanged staging issuer and
   `jwks_uri` returns the same signing key IDs as before (compare with a
   pre-window copy).
2. **Engine version.** Through the private IAM console or the private admin
   route, server info shows 26.8.2. The public route must not expose it.
3. **Login.** A real staging test person signs in to the AccessLobby web app
   with Code + PKCE. `GET /v1/me` returns the **same person ID as before the
   upgrade** (record it beforehand). Sign out works.
4. **Consumers.** Sign in to the reference consumer and to each WordPress
   staging site that uses AccessLobby. Each maps to the same local account as
   before; a local-permission denial still denies.
5. **Recovery mail (if enabled).** A password-reset or verification email is
   delivered over TLS; no plaintext fallback.
6. **Administration stays private.** `https://<iam host>/admin/`,
   `/realms/master/` and `/metrics` and `/health` return 404 publicly. The
   private IAM console still works through its own route.
7. **Excluded protocols (after the gateway step).** Through the public host,
   each returns 404:
   `/realms/accesslobby-first-party/protocol/saml/descriptor`,
   `/realms/accesslobby-first-party/clients-registrations/openid-connect` (GET
   and POST), `/realms/accesslobby-first-party/broker/after-first-broker-login`.
   The login page, `/resources/...` and token endpoints still work (item 3).
8. **Client address (after the gateway step).** A failed test login appears in
   Keycloak's login events with your real public address, not the Traefik
   container address. If Cloudflare proxying is on, expect a Cloudflare
   address unless Traefik was separately configured to trust Cloudflare.
9. **Operator console.** An operator opens `/admin` in the web app; if
   `OPERATOR_MFA_REQUIRED=true`, step-up still works.

## Rollback

Keycloak database migrations are **one-way**. Never start the 26.7.4 image
against a database that 26.8.2 has migrated, and never try to downgrade a
migrated database in place.

1. Stop `iam` (and `iam-config` if running).
2. Restore the **pre-upgrade IAM database backup** from prerequisite 5 into
   the IAM database (a fresh volume or the existing database after dropping
   and recreating it, per the [recovery runbook](recovery.md)). Restore the
   identity database only if it changed after the backup in a way that must
   match (normally it does not for an IAM-only change; if in doubt, restore
   the pair taken together).
3. Set `IAM_IMAGE` back to the recorded 26.7.4 digest **and** point the
   compose source back to the recorded pre-change revision, because that
   image cannot start with `--optimized`. Restore `IAM_GATEWAY_IMAGE` only if
   the gateway is the problem.
4. Redeploy `iam`, then `iam-config`. Repeat verification items 1, 3 and 4.
5. Record what failed, the timings and the evidence. Sign-ins made between
   the upgrade and the rollback are lost from the IAM database (for example
   new credentials or sessions); tell affected testers.

## What this change gives up

- The owned build's Guava upgrade. The official 26.8.2 image ships a
  scanner-flagged Guava version and Red Hat UBI packages (such as SQLite)
  that the owned Ubuntu runtime avoided. These are accepted only through the
  reviewed, expiring list in `infra/security/image-audit-exceptions.json`,
  each entry needing owner approval and renewal within 30 days.
- The reproducible, checksum-pinned source build and locked package inventory
  (kept in the repository, not built by default).
- The pinned Temurin runtime and its separate component proof; the official
  image's Red Hat OpenJDK 21 is used instead.

## What is not covered

Production, the off-host backup service, production recovery time, WordPress
estate changes, new consumers and privileged MFA enrollment are outside this
plan and keep their own gates (issues 7 and 10).

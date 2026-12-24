# Architecture

[Shared memory](README.md) · [Current status](STATUS.md) · [Decisions](DECISIONS_LOG.md)

This map covers [source 850c95a](https://github.com/WB-DevWorld/AccessLobby/tree/850c95a1921ee88c6fe3f2d987130033a4fb1626). Inspect the current revision before editing. Use the [development guide](DEVELOPMENT_GUIDE.md) for local startup and the [project overview](PROJECT_OVERVIEW.md) for actor permissions.

## System

```mermaid
flowchart TD
  B["Browser"] -->|"Sealed cookie"| W["Next.js web"]
  B -->|"OIDC redirects"| G["IAM gateway"]
  W -->|"Code exchange"| G
  G --> K["Keycloak"]
  K --> D["IAM database"]
  W -->|"Bearer"| A["NestJS identity API"]
  P["Independent peer"] -->|"Identity and entry"| A
  P -->|"Local permissions"| L["Peer data"]
  A -->|"Discovery and JWKS"| G
  A --> I["Identity database"]
```

The IAM gateway is nginx. Before it passes on a request that creates an account, it asks the API whether sign-up is open, for AccessLobby and for the app named by `client_id`, over the internal `registration-gate` network, and refuses unless the API says yes (ADR 031 section 7, ADR 033). Public routes that must stay closed (admin, master realm, metrics, health, root discovery) are a repeated staging preflight in [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md). This audit did not repeat that preflight.

Local Compose (`infra/compose.local.yaml`) runs only `iam-db`, `identity-db`, `iam`, and a one-shot `iam-config` reconciler. Start the API and web on the host with pnpm. Identity Postgres is published on `127.0.0.1:5433`. Keycloak is published on `127.0.0.1:8080`. Local IAM uses `start-dev --import-realm`. Production is specified to use `start` behind a trusted HTTPS proxy. An import creates a realm only when it is absent.

## Repository map

| Path | Responsibility |
| --- | --- |
| `apps/api/` | Identity API, SQL migrations, API tests, Docker image. |
| `apps/web/` | Next.js App Router UI, OIDC routes, PWA worker, web tests, Docker image. |
| `examples/reference-consumer/` | In-memory sample peer. Does not import API source. |
| `integrations/wordpress/` | Plugin `accesslobby-sso` `0.1.0-alpha.9`. Own Composer, PHPUnit, and docs. |
| `infra/keycloak/` | Theme `accesslobby`, realm template, owned source build, runtime package lock. Generated realm output is gitignored at `infra/keycloak/generated/`. |
| `infra/iam-gateway/` | Restricted public ingress image. |
| `infra/private-iam/` | Private console, certificate materialization, privileged MFA helper. |
| `infra/operations/` | Backup, monitor, inspection, staging promotion, and release checks. |
| `infra/scripts/` | Render and fast checks invoked by CI. Not fully listed in this audit. |
| `infra/compose.local.yaml` | Local IAM and identity databases. |
| `infra/compose.production.yaml` | Prepared production Compose. Not a deployment record. |
| `compose.dokploy.yaml`, `compose.consumer.dokploy.yaml`, `compose.enben-staging.dokploy.yaml` | Host Compose definitions. Not proof those hosts run this SHA. |
| `docs/adr/` | ADR 001 through ADR 021. There is no ADR 022 in this checkout. |
| `docs/runbooks/` | Operator procedures. |
| `docs/qa/` | Dated evidence. A passing note there applies only to the revision it names. |
| `docs/production-readiness/` | 72-hour mission maps. Consult the evidence branch for the mission clock. |
| `docs/handoff/` | Three shared memory files and supporting guides. |
| `.cursor/rules/identity.mdc` | Always-on identity rule. |
| `.cursor/rules/frontend.mdc` | UI rules when web files are in context. |

`pnpm-workspace.yaml` includes `apps/*`, `packages/*`, and `examples/*`. `packages/` was absent.

## API shape

`apps/api/src/main.ts` defines a single `ApiController` and wires stores at startup. There are no `*.module.ts` files. Introducing Nest modules would change this structure.

Startup loads `config()`, creates the identity pool, discovers the issuer JWKS with a 5-second timeout (`apps/api/src/auth.ts`), and builds stores. `GET /health/live` returns `{status, version}` without the database. `version` is `GIT_SHA` or `local` (`apps/api/src/config.ts`). `GET /health/ready` runs `SELECT 1` and returns 503 when the pool fails. `GET /health/alerts` (`apps/api/src/alert-status.ts`, and the website's own route) gives the coarse alarm state read by the uptime workflow ([ADR 036](../adr/036-error-and-sign-in-alerts.md)).

The required settings in `config()` are `OIDC_ISSUER` (HTTPS, or HTTP only for `localhost` / `127.0.0.1`, no trailing slash), `ALLOWED_CLIENT_IDS`, `OIDC_API_AUDIENCE`, `DATABASE_URL`. Optional settings include `PORT` (default 3001), `GIT_SHA`, `OPERATOR_MFA_REQUIRED` (`true` or `false` only).

### Token rules in `tokenVerifier` and `validateClaims`

- RS256, issuer, audience, required `exp`.
- `azp` must be allowed. [Client lookup](../../apps/api/src/applications.ts) requires an active first-party row when a row exists. Only an absent row falls back to the legacy allowlist.
- `sub` is required and is not the person ID.
- A present `iat` must be a non-negative safe integer at most five seconds in the future. A nonzero `session_not_before` requires a valid issuance time at or after that cutoff. See [identity.ts](../../apps/api/src/identity.ts).
- A present `sid` must be a non-empty string. The [web client and shared session end](../../apps/api/src/main.ts) and [receipt issuance](../../apps/api/src/peer-sessions.ts) require it.
- `acr` is copied when it is a string. Operator step-up uses the string `2`.

`PostgresIdentityStore.resolve` locks `(issuer, subject)`, returns the existing person, or inserts `persons` plus `iam_subject_links` in one transaction. First mapping re-checks request authentication before commit when the actor has an expiry. Suspended people are rejected by callers with 403. A non-zero `session_not_before` rejects bearers issued earlier.

### Routes present on the controller

VERIFIED by the decorators in `apps/api/src/main.ts`. Authority details are in [docs/integration-contract-v0.1.md](../integration-contract-v0.1.md). Do not add a route that accepts a caller-selected person ID for a self-scoped read.

| Area | Methods and paths |
| --- | --- |
| Health | `GET health/live`, `GET health/ready`, `GET health/alerts` |
| Identity | `GET v1/me`, `GET v1/consumer-capabilities`, `POST v1/session/end`, `POST v1/backchannel-logout` |
| Peer receipts | `POST v1/peer-sessions/status`, `POST v1/peer-sessions/end` |
| Account | `GET v1/account/sessions`, `POST v1/account/sessions/:handle/end`, `POST v1/account/devices/end-others`, `GET v1/account/security-events`, `GET v1/account/export`, `GET`/`POST v1/account/deletion-request`, `POST v1/account/deletion-request/cancel`, `GET v1/account/recovery`, `POST v1/account/recovery/key`, `POST .../key/remove`, `POST .../cancel`, `GET v1/account/application-access`, `GET`/`POST v1/account/connections/:clientId/organization` |
| Account recovery, signed out | `POST v1/public/account-recovery`, `POST v1/public/account-recovery/status` |
| Contexts | `GET v1/contexts`, `GET v1/my-organizations` |
| Organizations | `POST v1/organizations`, `GET v1/organizations/:organizationId`, `GET .../overview`, `GET .../members`, `GET .../invitations`, `POST .../invitations`, `DELETE .../invitations/:invitationId`, `PATCH .../members/:personId`, `DELETE .../members/:personId` |
| Invitations | `GET v1/invitations/:invitationId`, `POST v1/invitations/:invitationId/respond` |
| Applications | `POST v1/applications`, `GET v1/applications/mine`, `GET v1/applications/mine-page`, `GET v1/applications/:applicationId/progress`, `POST .../verify-origin`, `GET v1/applications/visible`, `POST v1/applications/:applicationId/favourite`, `GET v1/application-entry`, `GET/PATCH v1/applications/:applicationId`, `POST .../cancel`, `POST .../resubmit`, `POST/GET .../grants`, `GET .../grants/export`, `DELETE .../grants/:personId`, `GET/POST .../listing`, `POST .../long-description`; without sign-in: `GET v1/public/applications`, `GET v1/public/applications/:clientId` |
| Directory | `GET v1/directory`, `GET v1/directory/organizations/:publicId`, `GET/POST v1/organizations/:organizationId/listing`, `POST v1/admin/organizations/:organizationId/directory`; without sign-in: `GET v1/public/directory`, `GET v1/public/directory/organizations/:publicId` |
| Admin | `GET v1/admin/access`, people, operators, person detail, relationships, status, sessions, organizations, members, invitations, events, audit, audit export, application detail, readiness, launch, suspension, review, activation jobs and retry |

The stores next to `main.ts` include `identity.ts`, `organizations.ts`, `organization-workspace.ts`, `applications.ts`, `peer-sessions.ts`, `operators.ts`, `application-reviews.ts`, `person-controls.ts`, `application-lifecycle.ts`, `activation-jobs.ts`, `activation-worker.ts`, `application-suspension.ts`, `session-inspection.ts`, `account-sessions.ts`, `application-launch.ts`, `audit-tools.ts`, `application-grants.ts`, and the owner/operator read models. `platform-roles.ts` and `platform-registration.ts` hold console role management and the saved sign-up choice (ADR 030). CLI entry points include `manage-operator.ts`, `provision-app.ts`, `suspend-app.ts`, `invalidate-person-authentication-cli.ts` and `apply-registration.ts`.

Request budgets can return 429 `request_budget_exceeded` before protected work. The subject is the verified person/client or the socket. Forwarding headers cannot select the subject. A past CI failure expected 403 from `/v1/admin/access` and received 429 because the fixture shared a small budget. Only the fixture budget was raised. Production defaults were preserved. LEDGER in [CURRENT-WORK.md](../../CURRENT-WORK.md), 2 December 2026. Do not "fix" a 429 by raising production budgets.

## Web shape

App Router pages live under `apps/web/app/`. Server-only adapters live under `apps/web/lib/`. Shared presentation components live under `apps/web/components/`.

Verified pages include `/`, `/account`, `/identity`, `/recovery`, `/help`, `/privacy`, `/contexts`, `/security`, `/security/history`, `/sign-out`, `/apps`, `/apps/access`, `/apps/manage`, organization and invitation routes, and the `/admin` tree (people, sessions, relationships, organizations, applications, readiness, launch, suspension, activations, audit, operators).

### Auth cookies in `apps/web/lib/oidc.ts`

- Flow cookie `__Host-al-flow` on HTTPS, otherwise `al-flow`.
- Session cookie `__Host-al-session` on HTTPS, otherwise `al-session`.
- `SESSION_SECRET` must decode to 32 bytes. Encryption is `A256GCM`.
- `WEB_BASE_URL` must be a plain origin, HTTPS except for localhost.
- Session sealing uses an absolute expiry (`sealUntil`). Callback work must not extend token or receipt life.
- `unseal` allows 5 seconds of clock tolerance.

`apps/web/lib/admin.ts` states that every admin page and action calls the API independently. A layout, cookie, or token role is not platform authority.

PWA files include `apps/web/app/manifest.ts`, `apps/web/app/sw.js/route.ts`, `apps/web/lib/pwa-worker.ts`, and `apps/web/components/pwa-lifecycle.tsx`. The worker must not cache authenticated documents, tokens, or API authority. The standard is [docs/standards/PWA.md](../standards/PWA.md).

The web calls the API with the server-held access token. Tests and `.env.example` use `API_INTERNAL_URL`. Do not expose that token to a client component.

## Data model

Migrations are applied in the order in `apps/api/src/migration-files.ts`. Versions `007` and `008` are reserved for the external-preview line and must not be reused.

| Version | What it introduces |
| --- | --- |
| `001_identity` | `schema_migrations`, `persons`, `iam_subject_links` with primary key `(issuer, subject)`. |
| `002_session_revocation` | `revoked_oidc_sessions`, `oidc_logout_events`. |
| `003_organizations` | `organizations`, `organization_memberships`, `organization_invitations`, `organization_events`. |
| `004_applications` | `applications`, `application_grants`, `application_events`. |
| `005_peer_session_receipts` | `peer_session_receipts`. |
| `071_session_following_receipts` | Longer app sessions (SES-008): nullable `peer_session_receipts.absolute_expires_at`. Set only for v0.2 receipts, where `expires_at` is the moving idle limit and never passes it. |
| `006_wordpress_platform` | `applications.platform` of `web` or `wordpress`. |
| `009_platform_operators` | `platform_operator_roles`, `operator_audit_events`. Initial roles cover reading and review. |
| `010_application_reviews` | `application_reviews`. |
| `011_person_controls` | Role check widened to four roles. `persons.session_not_before`, status version, and status actor columns. |
| `012_application_lifecycle` | `application_lifecycle_commands`. |
| `013_activation_jobs` | `application_activation_jobs`. |
| `014_application_suspension` | Administration version and `suspended_by`. Does not modify IAM clients. |
| `015_session_inspection` | `console_session_endings`. |
| `016_application_launch` | `application_launches`, `application_launch_commands`. |
| `017_account_sessions` | `account_session_endings`, `account_security_events`. |
| `018_append_only_history` | Triggers that refuse `UPDATE`, `DELETE` and `TRUNCATE` on `operator_audit_events`, `application_events` and `organization_events`. Indexes for actor and target history filters and for per-organization and per-application history. No table or column changes. |
| `019_organisation_types` | Organisation type, business category and self-described type status columns on `organizations` (ADR 023). |
| `020_application_logos` | Reviewed app logos for sign-in pages (ADR 030, PR 170). |
| `021_platform_roles_and_registration` | Role check widened with `platform_admin` and `platform_owner` (ADR 031). `platform_registration_setting`: the saved sign-up choice and the version last applied to the realm. |
| `022_platform_legal_links` | `platform_legal_links`: operator-set URL and link text for the privacy notice and terms. No sequence; rows exist only after an operator saves. Changes are audited in `operator_audit_events` (`target_type` `legal_link`). |
| `023_person_application_connections` | `person_application_connections`: the apps a person has signed in to, for the account page list and disconnect (ADR 032). Grants nothing. |
| `024_sign_out_other_devices` | `person_device_cutoffs`: when a person last signed out their other devices and the one sign-in kept. `revoked_oidc_sessions.ended_at` and `peer_session_receipts.auth_time`, so a password typed after an ending is a new sign-in. |
| `025_application_signup` | Per-app sign-up switch on `applications` (`signup_open`, own version, who changed it and how) and `application_members` (first admitted entry, backfilled from receipts and grants). ADR 033. `023` and `024` belong to PRs 197 and 202. |
| `026_platform_support_contact` | Allows a `support` row in `platform_legal_links` (https page or `mailto:` address) for the operator-set support contact. Expand only. |
| `027_account_deletion_requests` | Account deletion requests (DAT-001): one open request per person, closing fields checked; completed or declined by an identity operator. |
| `029_membership_terms` | Membership terms (MEM-001): append-only `organization_membership_terms`; a trigger archives a left or removed membership when it is reopened. |
| `030_organization_owned_applications` | Organization-owned apps (OWN-001): `applications.owner_organization_id`; the organization's owners and administrators manage the app. |
| `031_application_transfers` | App transfers to an organization (OWN-002): one pending request per app, 7 days, the organization's owners or administrators accept. |
| `032_account_deletion_fulfilment` | Account deletion removal record (DAT-002): one fulfilment per completed request and one binding per captured sign-in link; verified only when every binding is confirmed. Evidence is never rewritten. |
| `033_application_directory` | `application_directory_entries` (DIR-001): an app's short description and its owner's choice to be listed publicly, with a trigger that turns the listing off when the owner, visibility or entry policy changes. `platform_directory_setting`: whether visitors who are not signed in may read the directory. |
| `034_authority_events` | Authority events ([EVT-001](decisions/EVT-001.md)): every membership, role, organization status, entry grant, app status or owner, and person status change appends an ordered event in the same transaction; deliveries to enrolled apps are tracked separately. |
| `035_organization_email_invitations` | Invitations by email (INV-001): `organization_email_invitations`, their delivery state and `mail_worker_status`; a separate mail worker sends them. |
| `036_organization_installations` | Customer installations and membership periods ([INST-001](decisions/INST-001.md)): a publisher organization offers its app, the customer confirms with a workspace reference; each stay in an organization is a period with its own ID. |
| `037_organization_assignments` | Direct and group reasons ([ASSIGN-001](decisions/ASSIGN-001.md)): a bounded capability catalogue, local groups of membership periods, and independent reasons with their own expiry; triggers end them with the period, group stay or installation. |
| `038_access_requests` | Access requests ([AREQ-001](decisions/AREQ-001.md)): a member asks for one capability with a reason and days; another owner or administrator approves (adding a direct reason) or declines once; open for 14 days. |
| `039_access_reviews` | Access reviews ([AREV-001](decisions/AREV-001.md)): a snapshot of every open reason in an installation, kept or ended once by reviewers other than the person, with a due date and a keep-or-end rule for what was missed. |
| `041_machine_identities` | A register of services and AI agents (MID-001): `machine_identities` with one owner, one responsible person and an end date, the apps each may use, and an append-only history. Holds no key or secret; lets nothing sign in. |
| `042_sharing_permissions` | What outside companies ask for and what each person answered (CNS-001): append-only `sharing_requests` and `sharing_decisions` with the exact wording. Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `043_machine_sign_in` | The one public key of a service or AI agent and the state of its sign-in client (MID-002). Public keys only. |
| `044_account_recovery` | Account recovery without email (REC-001): `account_recovery_keys` (hash only), `account_recovery_requests` and `account_recovery_approvals` (one row per operator, so nobody approves twice). Gaps in the numbers are reserved for other open work. |
| `045_long_descriptions` | DIR-002: `application_long_descriptions`, the append-only `application_description_history`, and `application_description_jobs` for the private writer. |
| `048_company_checks` | The yearly check of an outside company (CNS-002): legal name, proven website, privacy notice and contact, accepted terms and an operator's decision. Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `049_organization_sharing` | An organization's approval of an outside app before members share work details with it (CNS-004): work details in requests and answers, and every answer of an organization. Append-only. Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `050_sharing_deletions` | What a company says it deleted after people stopped sharing (CNS-003), append-only. Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `051_job_onboarding_rules` | Onboarding rules by job ([JOB-001](decisions/JOB-001.md)): a job per membership period; rules give a group stay and group reasons to everyone with the job, recorded as effects that a job change or retired rule ends. |
| `052_external_participants` | Guests and suppliers ([GUEST-001](decisions/GUEST-001.md)): a sponsor and an end date per membership period; past it, company reasons stop counting and the access check refuses. |
| `053_delegations` | Limited delegation ([DLG-001](decisions/DLG-001.md)): a member lends one capability they hold to a colleague for up to 30 days; it counts only while the giver holds it and is never passed on. |
| `054_invitation_reports` | Invitation reports (INV-002): a nullable `inviter_name` on both invitation tables, and `organization_invitation_reports`. |
| `055_organization_contacts` | Organization contacts (ORG-002): one billing, technical and security contact for each organization. |
| `056_organization_directory` | `organization_directory_entries` ([DIR-004](decisions/DIR-004.md)): an organization's public description, its owner's choice to be listed, a random public page ID, and whether an operator took the listing down. |
| `057_application_connection_signals` | `application_connection_signals`: when each app last used each part of the connection, and its last refusal code ([DEV-002](decisions/DEV-002.md)). One row per app and part, updated at most about once a minute; no person and no history. |
| `058_application_keys` | App keys ([DEV-003](decisions/DEV-003.md)): the public keys an app's managers registered, whether one is required, and whether the sign-in service has them. No private key is ever stored. |
| `059_application_support_contacts` | App support contact ([DEV-004](decisions/DEV-004.md)): one public email address or https page per app, set by its managers. |
| `060_application_groups` | App groups ([DEV-006](decisions/DEV-006.md)): a private name that keeps the live and test versions of one app together for its managers. It changes no access. |
| `063_operator_role_end_dates` | Operator roles that end by themselves ([ROL-001](decisions/ROL-001.md)): a nullable `expires_at` on `platform_operator_roles`, never on the owner role. |
| `064_operator_action_requests` | High-risk operator actions waiting for a second operator ([ROL-002](decisions/ROL-002.md)): one waiting request per action, open for 7 days; the approver is never the requester. |
| `065_favourite_applications` | `person_favourite_applications` (DIR-003): the apps a person marked as favourites. Deleted when their account deletion is completed. |
| `066_organization_units` | Branches, departments and teams of an organization, who is in them, and their history (UNIT-001). Ends unit stays when an organization membership ends. Grants nothing. |
| `067_unit_app_rules` | Apps for a whole unit ([UNIT-002](decisions/UNIT-002.md)): a rule owns one group of an installation, and triggers keep that group in step with the unit's people. |
| `069_directory_counts` | `directory_daily_counts` ([INS-003](decisions/INS-003.md)): how often each listed app or organization was shown and opened in the directory, one total a day, kept for 84 days. No person, session, address or search words. |
| `070_organization_choices` | `person_application_organization_choices`: which one organization, or none, a person lets a connected app see (ORG-001). Append-only versions; the newest counts. Only narrows `GET v1/my-organizations`; grants nothing. |
| `072_ai_controls` | AIC-001: `platform_ai_setting` (the operators' AI switch and monthly limit), `ai_requests` (each request to the AI provider and its cost, settled once and kept) and `ai_writer_report`. |
| `073_organization_stop_deletions` | What a company says it deleted after an organization stopped sharing its members' work details or removed the app (CNS-005), append-only. Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `074_agent_permissions` | What a service or AI agent may do beyond its owner's apps: `machine_app_permissions`, another owner's yes with an end date ([MID-003](decisions/MID-003.md)); `person_agent_permissions`, what a person lets an AI agent do for them in one app ([MID-004](decisions/MID-004.md)); and `machine_passes`, five-minute passes for one app, as hashes. |

Person status is `active` or `suspended`. Rows are not deleted to suspend someone. IAM and identity use different databases. Do not add a foreign key from one product database to another.

The tracked SQL set is `001`–`006` and `009`–`025` ([PR 155](https://github.com/WB-DevWorld/AccessLobby/pull/155) added `018`, PR 158 `019`, PR 170 `020`, the ADR 031 branch `021`, the legal links PR `022`, PR 197 `023`, PR 202 `024`, PR 201 `025`). Dated staging evidence covers `001`–`006` and `009`–`017` only. This audit did not query a live `schema_migrations` table. Confirm checksums on the host before applying anything new.

Operator, application and organization history is append-only from `018` onward. The API only inserts into these tables. A correction is a new event, never an edit. The runtime still connects as the schema owner, so an owner can disable the triggers; the least-privilege runtime role described in PR 155 is not deployed. The first `018` run briefly blocks writes to the three tables while it builds their indexes, because the runner applies every migration in one transaction.

## Request flow for sign-in

1. Browser hits `/auth/login`. The web creates a PKCE flow and redirects to the issuer.
2. Keycloak authenticates the human and redirects to `/auth/callback` with a code.
3. The web server exchanges the code, validates the ID token and access token, then calls `GET /v1/me` and `GET /v1/contexts` before creating a local session. Failure creates no session. Contract rule.
4. The API verifies the bearer, resolves or creates the person, and may attach a peer-session receipt when the client sends `x-accesslobby-session-receipt: 1` and is admitted.
5. The web seals the server-side session. Protected reads must not write a cookie that can overwrite a newer session. ADR 019.
6. The peer, if any, performs its own entry check and its own resource check.

See the [consumer regression test](../../examples/reference-consumer/test/http-boundaries.integration.test.mjs) before modifying logout. A delayed response must deny the original session without erasing a newer callback cookie.

Logout has two layers. `POST /v1/session/end` records a browser-session end for the token's own `sid`. RP-initiated logout ends the issuer session in that browser. Backchannel logout lets participating servers drop matching local sessions after verifying the logout token. Receipts are checked on an interval of at most 30 seconds with outage grace strictly under 90 seconds. Peers that never opted into receipts keep their own expiry.

## Operator and activation flow

1. A private CLI grants a role to an existing person ID.
2. The operator signs in through the normal web OIDC flow. `/admin` calls `GET /v1/admin/access`.
3. Review (`application_reviewer`) records an immutable decision bound to the configuration hash. Approval leaves the application inactive.
4. An `application_operator` enqueues an activation job. The browser does not activate IAM.
5. `apps/api/src/activation-worker.ts` rechecks authority, DNS, and IAM readback, then commits activation, job success, and audit together. Audit failure rolls back the database transaction. [Provisioning](../../apps/api/src/provision-app.ts) may already have created an IAM client. Inspect external state before retrying. Verify worker installation independently.
6. Suspension changes registry state and deletes that app's receipts, with application and operator audit in the same transaction. It does not delete grants or local peer accounts. The console route and the private `suspend-app` CLI both refuse `accesslobby-web` and `accesslobby-api`. The CLI records a NULL `suspended_by` and a NULL audit actor, the convention for protected shell actions, and then disables the IAM client with readback. The console does not change IAM clients.

The reference consumer's activation job succeeded once at attempt 1. A later signed-in callback returned 502. LEDGER in [docs/runbooks/release-checkpoint.md](../runbooks/release-checkpoint.md). Do not requeue that job to diagnose the 502.

## Delivery flow

1. Push to `main` runs CI (`.github/workflows/ci.yml`).
2. Publish workflows produce digest-pinned images and a release identity on branch `delivery/published-evidence`. See [docs/runbooks/release-checkpoint.md](../runbooks/release-checkpoint.md).
3. [Staging delivery](../../.github/workflows/promote-staging.yml) verifies the publisher independently of installation. The protected path requires an enrolled runner, policy and installation switch. Check [the runbook](../runbooks/staging-delivery-workflow.md) and the installed revision separately.
4. Manual `qualify_private` runs independently of installation. Conflicting flags stop the candidate. [The helper](../../infra/operations/promote_staging.py) checks a protected origin, installed baseline and Git history, reads a single service and rechecks the record. The [runbook](../runbooks/staging-delivery-workflow.md#interpret-a-private-qualification) explains `same_release` and `newer_publisher`. No dispatch follows from the presence of the job.

`guard_git` allows an automatic install, after a qualified baseline, only when the diff from `qualifiedSource` stays inside `CURRENT-WORK.md`, `docs/`, `apps/web/test/`, selected files under `apps/web/public/`, and `.css` files under `apps/web/app/` and `apps/web/components/`. Any other path raises `changed_scope_needs_qualification`. The module docstring names Dokploy `0.31.1` as the adapter it was written for. [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md) reported Dokploy `0.30.7` in September 2026. Which version is installed now is UNKNOWN.

## Component boundaries that are easy to break

- Do not resolve identity by email.
- Do not put organization, role, or admission claims into `/v1/me` or into OIDC tokens. The contract says `/v1/me` stays `accesslobby.identity.v0.1`.
- Do not let `accesslobby-web` require an ordinary application grant before its own account screens. The special case is in `main.ts` and is commented. Other clients still need entry before a receipt.
- Do not store access tokens in browser-readable storage.
- Do not treat a launch URL as authorization.
- Do not treat a recorded session row as a physical device.
- Do not cache private HTML or API responses in the service worker.
- Do not point the identity app at the Keycloak database, or a peer at the identity database.

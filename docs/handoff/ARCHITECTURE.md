# Architecture

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Current status](STATUS.md) · [Decisions](decisions/README.md)

How AccessLobby is built: parts, data, routes, workers and flows. Compared with the source at `a8d9f88` on 24 December 2026; statements about the source are **VERIFIED** there unless marked otherwise. It describes main, which is newer than production: [STATUS.md](STATUS.md) says what runs where. For actors and scope see the [project overview](PROJECT_OVERVIEW.md); for commands the [development guide](DEVELOPMENT_GUIDE.md).

## The system

```mermaid
flowchart TB
  Person["Person's browser"] --> Proxy["Reverse proxy (HTTPS)"]
  App["Connected app's server"] --> Proxy
  Proxy --> Web["web<br/>Next.js site and installable app"]
  Proxy --> Api["api<br/>NestJS identity API"]
  Proxy --> Gw["iam-gateway<br/>nginx, allowed paths only"]
  Gw --> Iam["iam<br/>Keycloak"]
  Gw -->|"is sign-up open?"| Api
  Web --> Api
  Iam --> IamDb[("iam-db<br/>PostgreSQL")]
  Api --> IdDb[("identity-db<br/>PostgreSQL")]
  Act["activation-worker"] --> IdDb
  Act --> Iam
  Mail["mail-worker"] --> IdDb
  Mail --> Smtp["Mail provider"]
  Desc["description-writer"] --> IdDb
  Desc --> Ai["AI provider"]
```

| Service in [`compose.dokploy.yaml`](../../compose.dokploy.yaml) | Does | Reaches |
| --- | --- | --- |
| `web` | Pages, sign-in callback, sealed session cookie, offline shell | API; sign-in for the code exchange |
| `api` | Checks tokens, resolves the person, holds organizations, apps, access and operator rules | Identity database; Keycloak's public keys and private metrics |
| `iam-gateway` | Passes only the first-party realm and its assets, limits attempts per client, asks the API whether sign-up is open, shows an outage page | Keycloak, API |
| `iam` | Passwords, second steps, passkeys, OIDC sessions, sign-in emails | Its own database |
| `iam-config` | Runs once per install: applies and reads back the realm settings | Keycloak |
| `migrate` | Runs once per install: applies database migrations and makes the API's limited database account | Identity database |
| `activation-worker` | Registers approved apps in Keycloak, and moves them to an approved new address, with a narrow account ([ADR 034](../adr/034-activation-from-the-operator-console.md)) | Identity database, Keycloak, DNS |
| `mail-worker` | Sends queued invitation emails ([ADR 037](../adr/037-private-mail-worker.md)) and, to app managers who asked for them, emails about new requests ([NOTE-002](decisions/NOTE-002.md)). Without the `MAIL_*` settings it sends nothing. Also removes old addresses, and once an hour sharing records that ended 3 years ago ([CNS-007](decisions/CNS-007.md)). Where switched on, removes finished records once a day at 04:30 UTC ([RET-001](decisions/RET-001.md)) | Identity database, mail provider |
| `description-writer` | Writes long app descriptions within a spending limit ([DIR-002](decisions/DIR-002.md)). Idle without a provider key | Identity database, AI provider |
| `iam-db`, `identity-db` | Two separate PostgreSQL 17 databases with separate accounts | Nothing |

Only `web`, `api` and `iam-gateway` join the public proxy network. The databases and Keycloak sit on internal networks, and no service publishes a port on the host. Each worker that needs the internet has its own outgoing network. All images are pinned by digest.

The gateway refuses an account creation unless the API says that sign-up is open for AccessLobby and for the app named by `client_id` ([ADR 031](../adr/031-platform-roles-and-registration-control.md), [ADR 033](../adr/033-app-sign-up-open-or-closed.md)). Administration, the master realm, metrics and root paths are never passed on.

### Environments

| Environment | Shape | Files |
| --- | --- | --- |
| Your computer | Two databases and Keycloak in Compose; API and website run on the host | [`infra/compose.local.yaml`](../../infra/compose.local.yaml) |
| Staging and today's production | One server each, all services above. The databases can send every change to storage elsewhere too ([HOST-005](decisions/HOST-005.md)), switched off | [`compose.dokploy.yaml`](../../compose.dokploy.yaml) |
| Next production, no visitors yet | Three servers: two run the application, two hold the databases, and each has a voter for automatic takeover. Every database change can also go, encrypted, to storage in another region ([HOST-004](decisions/HOST-004.md)), switched off | [`compose.production-app.yaml`](../../compose.production-app.yaml), [`-database`](../../compose.production-database.yaml), [`-voter`](../../compose.production-voter.yaml), [ADR 038](../adr/038-three-server-production.md) |
| During an install | A small separate page that says AccessLobby will be back | [`infra/holding-page`](../../infra/holding-page), [runbook](../runbooks/holding-page.md) |
| On the monitoring server | The [public status page](https://status.accesslobby.com) that reads the checks made there, so it does not depend on AccessLobby | [`infra/status-page`](../../infra/status-page), [runbook](../runbooks/status-page.md) |

[`infra/compose.production.yaml`](../../infra/compose.production.yaml) is an early baseline that no environment uses; tests still read it.

## Repository map

| Path | Holds |
| --- | --- |
| `apps/api/` | Identity API, workers, database migrations, tests, image |
| `apps/web/` | Website, OIDC routes, installable app, tests, image |
| `packages/node-kit/` | Sign-in kit for Node.js and Next.js apps. Built with `npm pack`, not on npm ([DEV-005](decisions/DEV-005.md)) |
| `integrations/wordpress/` | The WordPress plugin with its own Composer, tests and documents |
| `examples/reference-consumer/` | A sample connected app. It imports nothing from the API |
| `design/` | Colour and size tokens that generate the styles of the website, sign-in pages and emails |
| `infra/keycloak/` | Image, realm template, realm reconciliation, themes. `runtime/` and `source-build/` guard an archived own build |
| `infra/iam-gateway/`, `infra/holding-page/`, `infra/status-page/` | The restricted entrance to sign-in; the page shown during an install; the public status page |
| `infra/production/` | Database takeover, routing and health files for three servers |
| `infra/private-iam/` | Private access to Keycloak's own console |
| `infra/operations/` | Installing, backup, monitoring, inspection and release checks |
| `infra/scripts/` | CI checks, browser and database journeys, realm rendering |
| `docs/` | See the [knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) |

## The API

[`main.ts`](../../apps/api/src/main.ts) starts the server, [`services.ts`](../../apps/api/src/services.ts) creates the stores, and one NestJS controller per area in [`controllers/`](../../apps/api/src/controllers/) maps routes to them ([CTL-001](decisions/CTL-001.md)). A store is one file per subject that talks to PostgreSQL directly through `pg`. There is no ORM.

At startup it reads [`config.ts`](../../apps/api/src/config.ts), finds the issuer's keys and builds the stores. `GET /health/live` answers without the database and names the release. `GET /health/ready` asks the database. `GET /health/alerts` gives a coarse alarm state ([ADR 036](../adr/036-error-and-sign-in-alerts.md)). Required settings are `OIDC_ISSUER`, `ALLOWED_CLIENT_IDS`, `OIDC_API_AUDIENCE` and `DATABASE_URL`. The API uses a database account without rights to change tables ([SEC-004](DECISIONS_LOG.md#sec-004)).

### Token rules in `tokenVerifier` and `validateClaims`

- RS256, issuer, audience, required `exp`.
- `azp` must be allowed. [Client lookup](../../apps/api/src/applications.ts) requires an active first-party row when a row exists. Only an absent row falls back to the legacy allowlist.
- `sub` is required and is not the person ID.
- A present `iat` must be a non-negative safe integer at most five seconds in the future. A nonzero `session_not_before` requires a valid issuance time at or after that cutoff. See [identity.ts](../../apps/api/src/identity.ts).
- A present `sid` must be a non-empty string. The [web client and shared session end](../../apps/api/src/controllers/sessions.ts) and [receipt issuance](../../apps/api/src/peer-sessions.ts) require it.
- `acr` is copied when it is a string. Operator step-up uses the string `2`.

`PostgresIdentityStore.resolve` locks `(issuer, subject)`, returns the existing person, or inserts `persons` plus `iam_subject_links` in one transaction. First mapping re-checks request authentication before commit when the actor has an expiry. Suspended people are rejected by callers with 403. A non-zero `session_not_before` rejects bearers issued earlier.

### Routes

[`route-table.txt`](../../apps/api/test/route-table.txt) lists all of them with who may call each and its request budget; a test keeps it current. The [integration contract](../integration-contract-v0.1.md) defines who may call what. Never add a route that accepts a person ID chosen by the caller for that caller's own data.

| Area | Paths | Main files |
| --- | --- | --- |
| Health | `health/live`, `health/ready`, `health/alerts` | `alert-status.ts` |
| Who is this? | `v1/me`, `v1/consumer-capabilities` | `auth.ts`, `identity.ts` |
| Sessions of connected apps | `v1/peer-sessions/*`, `v1/session/end`, `v1/backchannel-logout` | `peer-sessions.ts`, `logout.ts` |
| May this person enter? | `v1/application-entry`, `v1/my-organizations`, `v1/my-organization-access/check` | `application-grants.ts`, `organization-access.ts` |
| Asking to be let in ([ENT-001](decisions/ENT-001.md)) | `v1/entry-requests` and `v1/entry-requests/:clientId` for the person, who can also take a question back, `v1/applications/:id/entry-requests` for the app's managers | `application-entry-requests.ts` |
| Suspending an organization ([ORG-003](decisions/ORG-003.md)) | `v1/admin/organizations/:id/suspension` for operators, `v1/organizations/:id/standing` for its members, also while it is suspended | `organization-suspension.ts` |
| What waits for an app's managers ([NOTE-002](decisions/NOTE-002.md)) | `v1/application-requests` for both kinds of request, `v1/application-requests/email` for the email about new ones | `application-requests.ts` |
| Who left an organization | `v1/organizations/:id/departures` ([LEAVE-001](decisions/LEAVE-001.md)) | `organization-departures.ts` |
| Own account | `v1/account/*`: sessions, devices, connections, responsibilities, export, deletion, terms, recovery, history, identity check result | `account-*.ts`, `verification-results.ts` |
| Joining two accounts (off) | `v1/account/merge/*`, `v1/organizations/:id/account-merges`. Nothing starts unless `ACCOUNT_MERGE_ENABLED` is `true` and the mail worker runs ([MRG-001](decisions/MRG-001.md)) | `account-merge.ts`, `account-merge-moves.ts`, `account-merge-mail.ts` |
| Organizations | `v1/organizations/*`, `v1/contexts`, `v1/invitations/*` | `organizations.ts`, `organization-*.ts`, `email-invitations.ts` |
| Company apps and access | `v1/organization-installations/*`, `v1/application-transfers/*`, app moves (`v1/applications/:id/move`, `v1/application-moves/:id/decision`, `v1/organizations/:id/application-moves`, `v1/account/application-moves`, [OWN-005](decisions/OWN-005.md)): groups, reasons, requests, reviews and their schedule, jobs, guests, lending, rule renewals ([RENEW-001](decisions/RENEW-001.md)); `v1/organizations/:id/access-report`; `v1/organizations/:id/notices` ([NOTE-001](decisions/NOTE-001.md)) ([RPT-001](decisions/RPT-001.md)) | `company-apps.ts`, `access-*.ts`, `access-review-scheduler.ts`, `rule-renewals.ts`, `organization-notices.ts`, `job-rules.ts`, `delegations.ts`, `application-moves.ts` |
| Apps and their owners | `v1/applications/*`, `v1/application-groups/*`; test apps ([TST-001](decisions/TST-001.md)) under `v1/application-tests` | `applications.ts`, `application-*.ts`, `test-applications.ts` |
| Changing an app in use | `v1/applications/:id/change` for its managers, `v1/admin/application-changes` for reviewers ([CHG-001](decisions/CHG-001.md)) | `application-changes.ts`; the switch runs in the activation worker, `application-change-worker.ts` |
| Public, without sign-in | `v1/public/*`, `v1/legal-links`, `v1/app-logos/*`, `v1/app-support/*` | `application-directory.ts`, `platform-registration.ts`, `legal-links.ts` |
| Shared directory of apps and organizations ([DIR-004](decisions/DIR-004.md)) | `v1/directory/*`, `v1/public/directory/*`, and `listing` under an organization | `organization-directory.ts`, `application-directory.ts`; pictures and categories ([DIR-005](decisions/DIR-005.md)) in `application-picture-store.ts`, `application-pictures.ts`, `application-categories.ts` |
| Services and AI agents | `v1/machine-identities/*`, `v1/machine-entry`, `v1/machine-passes`, `v1/machine-changes`, `v1/standing`, `v1/platform-applications`, `v1/account/agents` | `machine-identities.ts`, `machine-sign-in.ts`, `machine-app-permissions.ts`, `machine-passes.ts`, `platform-applications.ts`, `agent-changes.ts`, `standing.ts`, `person-agents.ts` |
| Results of identity and business checks (off) | `v1/verification-results`. It answers "not found" while `VERIFICATION_SERVICE_ID` is empty ([VER-001](decisions/VER-001.md)) | `verification-results.ts` |
| Telling apps that access changed (sending off) | `v1/applications/:id/authority-notices`: an app's managers set or clear the https address its notices go to ([DLV-001](decisions/DLV-001.md)) | `authority-notice-delivery.ts`, `authority-events.ts` |
| Outside companies (off) | `v1/sharing-permissions/*` and parts of the organization routes. They answer "not found" unless `OUTSIDE_APPS_ENABLED` is `true` | `sharing-*.ts`, `company-checks.ts`, `external-*.ts` |
| Speed for visitors | `v1/public/page-speed`, `v1/admin/page-speed` ([SPD-001](decisions/SPD-001.md)) | `page-speed.ts` |
| Plans and invoices (off) | `v1/organizations/:id/billing`, `v1/admin/billing/*`. They answer "not found" unless `BILLING_ENABLED` is `true` ([BILL-001](decisions/BILL-001.md)) | `billing.ts` |
| Operators | `v1/admin/*` | `operators.ts`, `platform-*.ts`, `activation-*.ts`, `second-person.ts` |

The API counts how often directory listings are shown and opened ([INS-003](decisions/INS-003.md)). The website marks a real page view with `x-accesslobby-page-view: 1`; `directory-visibility.ts` keeps the counts in memory and saves them about once a minute and at shutdown, so a crash can lose the last minute.

The API also runs a timer, `access-review-scheduler.ts`, 30 seconds after start and then every 5 minutes: it closes access reviews past their due date and starts the reviews of due schedules ([AREV-002](decisions/AREV-002.md)). It skips a suspended organization, and closes nothing there for seven days after the suspension is lifted. Several API instances can run it together; each skips the rows another holds. A second timer in `rule-renewals.ts` renews, a week before it ends, the access of job and team rules set to renew by themselves ([RENEW-001](decisions/RENEW-001.md)). A third, in `authority-notice-delivery.ts`, sends recorded access changes to apps every 15 seconds, and starts only when `AUTHORITY_NOTICES_ENABLED` is `true`, which no deployment sets ([DLV-001](decisions/DLV-001.md)). A fourth, in `application-moves.ts`, 50 seconds after start and then every minute, finishes app moves whose waiting time has passed, or ends them as stopped, and starts only when `APPLICATION_MOVES_ENABLED` is `true` ([OWN-005](decisions/OWN-005.md)).

Private commands run inside the API image: `migrate.ts`, `manage-operator.ts` (the first owner), `provision-app.ts`, `suspend-app.ts`, `apply-registration.ts`, `invalidate-person-authentication-cli.ts` and `restore-record-cli.ts` ([RST-002](decisions/RST-002.md), [RST-003](decisions/RST-003.md)).

Request budgets can return 429 `request_budget_exceeded` before protected work. The subject is the verified person/client or the socket. Forwarding headers cannot select the subject. A past CI failure expected 403 from `/v1/admin/access` and received 429 because the fixture shared a small budget. Only the fixture budget was raised. Production defaults were preserved. LEDGER in [CURRENT-WORK.md](../../CURRENT-WORK.md), 2 December 2026. Do not "fix" a 429 by raising production budgets.

## The website

Pages are under `apps/web/app/`, server-only code under `apps/web/lib/`, shared parts under `apps/web/components/`. List the pages with `find apps/web/app -name page.tsx`.

| Area | Pages |
| --- | --- |
| Public | `/`, `/business`, `/products`, `/directory`, `/developers`, `/trust`, `/privacy`, `/help`, `/recovery` |
| Own account | `/account`, `/identity`, `/security`, `/contexts`, `/accounts` (switch account), `/switch` (switch app), `/two-step`, `/invitations` |
| Apps | `/apps`, `/apps/connected`, `/apps/access`, `/apps/agents` (limits a person sets on an AI agent), `/apps/record` (what they agreed to share), and `/apps/manage` for app owners |
| Organizations | `/organizations/[id]` with members, people who left (`leavers`), structure, apps, access requests, reviews and jobs |
| Operators | `/admin` |

The website calls the API with an access token that stays on its server. `apps/web/lib/admin.ts` asks the API again for every admin page and action: a layout, cookie or token role is never authority. Security headers and the content policy are in [`security-headers.ts`](../../apps/web/lib/security-headers.ts).

Public pages that are the same for everybody may be kept by Cloudflare for five minutes. `proxy.ts` marks only plain visits: no cookie, no question in the address ([PERF-001](decisions/PERF-001.md)). Nothing is kept until the owner adds the [cache rule](../runbooks/public-page-cache.md).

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

```mermaid
erDiagram
  PERSON ||--o{ SIGN_IN_LINK : "issuer and subject"
  PERSON ||--o{ MEMBERSHIP : has
  ORGANIZATION ||--o{ MEMBERSHIP : has
  ORGANIZATION ||--o{ UNIT : "branches, teams"
  APPLICATION }o--|| OWNER : "a person or an organization"
  APPLICATION ||--o{ ENTRY_GRANT : "who may enter"
  ORGANIZATION ||--o{ INSTALLATION : uses
  APPLICATION ||--o{ INSTALLATION : "is used through"
  INSTALLATION ||--o{ ACCESS_REASON : "direct, group, job"
  MEMBERSHIP ||--o{ ACCESS_REASON : receives
```

A simplified picture; the SQL decides. Migrations are applied in the order in [`migration-files.ts`](../../apps/api/src/migration-files.ts), which also checks their checksums. Numbers have gaps on purpose: `007` and `008` are reserved for ever, others were given to work that did not need them. A migration only adds, because the previous release must run on the new database; CI proves that with real old and new builds.

| Version | What it introduces |
| --- | --- |
| `001_identity` | `schema_migrations`, `persons`, `iam_subject_links` with primary key `(issuer, subject)`. |
| `002_session_revocation` | `revoked_oidc_sessions`, `oidc_logout_events`. |
| `003_organizations` | `organizations`, `organization_memberships`, `organization_invitations`, `organization_events`. |
| `004_applications` | `applications`, `application_grants`, `application_events`. |
| `005_peer_session_receipts` | `peer_session_receipts`. |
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
| `028_activation_automation` | The operators' switch for the private activation worker and its last report ([ADR 034](../adr/034-activation-from-the-operator-console.md)). |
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
| `040_application_insights` | Private totals per app for its managers ([INS-001](decisions/INS-001.md)): counts, never who. |
| `041_machine_identities` | A register of services and AI agents (MID-001): `machine_identities` with one owner, one responsible person and an end date, the apps each may use, and an append-only history. Holds no key or secret; lets nothing sign in. |
| `042_sharing_permissions` | What outside companies ask for and what each person answered (CNS-001): append-only `sharing_requests` and `sharing_decisions` with the exact wording. Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `043_machine_sign_in` | The one public key of a service or AI agent and the state of its sign-in client (MID-002). Public keys only. |
| `044_account_recovery` | Account recovery without email (REC-001): `account_recovery_keys` (hash only), `account_recovery_requests` and `account_recovery_approvals` (one row per operator, so nobody approves twice). Gaps in the numbers are reserved for other open work. |
| `045_long_descriptions` | DIR-002: `application_long_descriptions`, the append-only `application_description_history`, and `application_description_jobs` for the private writer. |
| `046_external_identities` | Private IDs per outside company ([PID-001](decisions/PID-001.md)). Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `047_external_sign_in_state` | State of the separate sign-in service for outside companies ([EXT-001](decisions/EXT-001.md)). Unused while it is off. |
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
| `068_staff_import` | A company's staff directory connection ([SCIM-001](decisions/SCIM-001.md)). Off unless `STAFF_IMPORT_ENABLED` is set. |
| `069_directory_counts` | `directory_daily_counts` ([INS-003](decisions/INS-003.md)): how often each listed app or organization was shown and opened in the directory, one total a day, kept for 84 days. No person, session, address or search words. |
| `070_organization_choices` | `person_application_organization_choices`: which one organization, or none, a person lets a connected app see (ORG-001). Append-only versions; the newest counts. Only narrows `GET v1/my-organizations`; grants nothing. |
| `071_session_following_receipts` | Longer app sessions (SES-008): nullable `peer_session_receipts.absolute_expires_at`. Set only for v0.2 receipts, where `expires_at` is the moving idle limit and never passes it. |
| `072_ai_controls` | AIC-001: `platform_ai_setting` (the operators' AI switch and monthly limit), `ai_requests` (each request to the AI provider and its cost, settled once and kept) and `ai_writer_report`. |
| `073_organization_stop_deletions` | What a company says it deleted after an organization stopped sharing its members' work details or removed the app (CNS-005), append-only. Unused while `OUTSIDE_APPS_ENABLED` is off. |
| `074_agent_permissions` | What a service or AI agent may do beyond its owner's apps: `machine_app_permissions`, another owner's yes with an end date ([MID-003](decisions/MID-003.md)); `person_agent_permissions`, what a person lets an AI agent do for them in one app ([MID-004](decisions/MID-004.md)); and `machine_passes`, five-minute passes for one app, as hashes. |
| `075_access_review_schedules` | Regular access reviews (AREV-002): `access_review_schedules`, one active per installation, which only moves forward or ends once, and `access_reviews.schedule_id` for the reviews it started. |
| `076_verification_results` | Outcomes that ZeroTrust Verify sends about a person's identity or an organization's type (VER-001): outcome, time and opaque references, never evidence. Never edited; a person's go when their account is deleted. Unused while `VERIFICATION_SERVICE_ID` is empty. |
| `077_outside_app_activation` | Lets an app of an outside company become active, if an organization owns it ([EXT-003](decisions/EXT-003.md)). The routes that use this are switched off. |
| `078_terms_acceptance` | `terms_versions`, each published version of the terms with its page addresses, and `person_terms_acceptances`, who agreed to which and when ([LEG-003](decisions/LEG-003.md)). Both append-only. Empty until an operator publishes. |
| `079_agent_change_requests` | `agent_change_requests`: each change an AI agent asked a person for, and the answer ([MID-005](decisions/MID-005.md)). `person_agent_permissions.asks_before_change` marks a permission that asks; `machine_passes.change_request_id` ties a pass to one change. |
| `080_ended_sharing_records` | `member_stop_deletions`: what a company says it deleted after a member left or a guest's end date passed. Sharing decisions, organization answers and the statements about them may be deleted only 3 years after they ended; `remove_ended_sharing_records()` does it with the owner's rights, so the API role still cannot ([CNS-007](decisions/CNS-007.md)). |
| `081_application_pictures` | Pictures, category and related apps ([DIR-005](decisions/DIR-005.md)): a nullable `category` on `application_directory_entries`; `application_pictures`, up to four checked pictures of an app with a description each; `application_picture_decisions`, whether an operator took them down. |
| `082_rule_renewals` | Renewing access from job and team rules (RENEW-001): `renews` on both rule tables, and `organization_rule_renewals`, which reason replaced which and who renewed it. Never changed. |
| `083_authority_notice_endpoints` | Where an app's notices go (DLV-001): one open https address per app, set and ended by its managers. An address only ends; nothing is deleted. |
| `084_organization_member_names` | Names in teams (NAM-001): the name a person shows to one organization, removed by a trigger when the membership ends, and `organizations.member_list_visibility`. |
| `085_application_changes` | Requests to change the address or entry rule of an app in use (CHG-001): the old and new settings, DNS proof, review and outcome. One open request per app; what was asked for never changes, and ended requests are kept. |
| `086_person_email_lookup` | Finding a person by email address (PPL-001): a keyed fingerprint of the verified address, and its key. No address. |
| `087_organization_departures` | What happened when someone left an organization ([LEAVE-001](decisions/LEAVE-001.md)): `organization_departures`, one row per person who left, and `organization_departure_apps`, each app it concerned. Never changed. |
| `088_directory_search_text` | The searched words of each directory listing, kept by triggers, and their indexes ([DIR-006](decisions/DIR-006.md)). Uses `pg_trgm` where it may be added. |
| `089_company_separation` | Row-level security on nine organization tables ([SEC-008](decisions/SEC-008.md)): once the API names an organization in a transaction, the database shows only that one's rows. |
| `090_test_applications` | Test apps ([TST-001](decisions/TST-001.md)): `applications.test_only`, with checks that keep such an app on the maker's own computer, and `test_applications`, what the private worker still has to do. |
| `091_billing` | Plans, which plan an organization is on, and invoices ([BILL-001](decisions/BILL-001.md)). Prices and sent invoices never change. Unused while `BILLING_ENABLED` is off. |
| `092_history_period_and_page_speed` | `history_period`, written only by the migration job, and `remove_old_history` for the three general history tables ([HIS-001](decisions/HIS-001.md)); `page_speed_days`, totals without a visitor ([SPD-001](decisions/SPD-001.md)) |
| `093_platform_applications` | Which services may ask for the sign-in of new apps, and which app each asked for (PLT-001). Append-only. |
| `094_application_entry_requests` | The newest question of each person to each restricted app they were not let into (ENT-001). It never grants entry. Deleted with the account. |
| `095_company_access_separation` | The row-level security of `089` on 22 more tables ([SEC-010](decisions/SEC-010.md)): app access, jobs, guests, lent access, reviews, membership periods, installations and the staff import. |
| `096_application_request_emails` | The address of a person who asked for emails about new requests for their apps, and how far those emails got ([NOTE-002](decisions/NOTE-002.md)). Deleted when they turn it off, manage no app any more or close their account. |
| `097_organization_standing` | `organization_standing_changes`: every decision to suspend an organization or lift that, kept for good ([ORG-003](decisions/ORG-003.md)). A trigger moves on the change stream of each app the organization uses. |
| `098_company_rescue` | Requests for a new owner and the operators' approvals ([OWN-003](decisions/OWN-003.md)): `organization_owner_requests` and `organization_owner_request_approvals`, one open request per company. `organizations.managers_due_at`, kept by triggers, and `organization_memberships.leaving_announced_at` ([OWN-004](decisions/OWN-004.md)). |
| `099_account_merges` | A person joins two accounts of their own ([MRG-001](decisions/MRG-001.md)): the merge and its proof, accepted apps, roles an owner agreed to, what moved (for undoing) and the warning emails. Email addresses are removed when the merge ends. |
| `100_person_names` | The name on a person's account, copied from their verified token at their own visit, for operators and the managers of apps they use ([NAM-002](decisions/NAM-002.md)). Deleted with the account. |
| `101_application_review_reasons` | Why a review said no, one of six fixed codes, shown to the app's owner ([REV-001](decisions/REV-001.md)). Decisions before it have none. |
| `102_application_moves` | An organization's app moving to another organization or to a person ([OWN-005](decisions/OWN-005.md)): both sides agree, a second owner if there is one, then 7 days to cancel. One open move per app; rows are never deleted or rewritten. |
| `103_second_owner` | A second owner for every organization ([OWN-006](decisions/OWN-006.md)): `organizations.owners_due_at`, by when it needs one, kept by triggers on memberships and guests beside those of `098`; `owners_frozen_at` while it is frozen for want of one, and `owners_unfrozen_at`. The API freezes in a pass every five minutes; the trigger lifts. |
| `104_owner_reminder_emails` | Emails to owners about the two owner rules ([OWN-007](decisions/OWN-007.md)): `organization_owner_addresses`, the confirmed address of people who own an organization and of nobody else, and `organization_owner_reminders`, what each was told last. The mail worker sends and cleans up. |
| `105_finished_record_removal` | `remove_finished_records` and the periods it obeys ([RET-001](decisions/RET-001.md)). The guards of `authority_events` (034) and `organization_access_requests` (038) now let a row go once it is 12 months old and no longer needed. No new table or column. |

Person status is `active` or `suspended`. Rows are not deleted to suspend someone. IAM and identity use different databases. Do not add a foreign key from one product database to another.

Operator, app and organization history is append-only from `018` on: a correction is a new event. The API's own database account cannot switch those triggers off ([SEC-004](DECISIONS_LOG.md#sec-004)). Confirm which migrations a server has from its `schema_migrations` table, never from this page.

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

```mermaid
flowchart LR
  PR["Pull request<br/>checks"] --> Q["Merge queue<br/>all checks on the merged result"]
  Q --> M["main"]
  M --> P["Publish<br/>fixed images, scan, release identity"]
  P --> S["Staging<br/>backup, install, checks, report"]
  S -->|"owner says yes"| Prod["Production<br/>by hand"]
```

1. The [merge queue](DECISIONS_LOG.md#del-001) tests exactly the commit that becomes main. Main reuses that result ([DEL-003](decisions/DEL-003.md)).
2. `publish.yml` builds the images, scans them, and writes a release identity with every digest. `release-components.yml` then signs a list of the components in each image; nothing waits for it ([REL-005](decisions/REL-005.md)).
3. `promote-staging.yml` backs up both databases, installs, and reports what it proved ([how it works](../runbooks/staging-auto-promotion.md), [REL-002](DECISIONS_LOG.md#rel-002)). It interrupts sign-in for about a minute.
4. Production is a manual step after the owner's yes ([GOV-001](DECISIONS_LOG.md#gov-001), [go-live runbook](../runbooks/go-live-accesslobby-com.md)).

## Component boundaries that are easy to break

- Do not resolve identity by email.
- Do not put organization, role, or admission claims into `/v1/me` or into OIDC tokens. The contract says `/v1/me` stays `accesslobby.identity.v0.1`.
- Do not let `accesslobby-web` require an ordinary application grant before its own account screens. The special case is in `main.ts` and is commented. Other clients still need entry before a receipt.
- Do not store access tokens in browser-readable storage.
- Do not treat a launch URL as authorization.
- Do not treat a recorded session row as a physical device.
- Do not cache private HTML or API responses in the service worker.
- Do not point the identity app at the Keycloak database, or a peer at the identity database.

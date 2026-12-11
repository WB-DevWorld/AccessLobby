# Architecture

Read [README.md](README.md) and [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md) first. This file describes the structure that is in the checkout at `135b692`. Runtime host layout beyond the public health checks is not re-inventoried here.

## System

```text
Browser
  │  Code + PKCE, state, nonce
  ▼
Next.js web (apps/web)                    Keycloak (IAM database)
  │  sealed HttpOnly session                credentials, OIDC sessions, iss/sub
  │  bearer stays on the server             realm accesslobby-first-party
  ▼
NestJS API (apps/api)  ──JWT via issuer JWKS──►  IAM gateway (public ingress)
  │  person UUID, grants, operator roles
  ▼
Identity PostgreSQL (separate database and credentials)

Peers (reference consumer, WordPress, future POII/DonLoft)
  validate OIDC themselves, call the API, keep local users and permissions
```

The IAM gateway is nginx. Public routes that must stay closed (admin, master realm, metrics, health, root discovery) are a repeated staging preflight in [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md). This audit did not repeat that preflight.

Local Compose (`infra/compose.local.yaml`) runs only `iam-db`, `identity-db`, `iam`, and a one-shot `iam-config` reconciler. The API and web are started on the host with pnpm, not as Compose services in that file. Identity Postgres is published on `127.0.0.1:5433`. Keycloak is published on `127.0.0.1:8080`. Local IAM uses `start-dev --import-realm`. Production is specified to use `start` behind a trusted HTTPS proxy. An import creates a realm only when it is absent.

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
| `infra/operations/` | Backup, monitor, inspection, staging promotion, and the read-only qualification helper. |
| `infra/scripts/` | Render and fast checks invoked by CI. Not fully listed in this audit. |
| `infra/compose.local.yaml` | Local IAM and identity databases. |
| `infra/compose.production.yaml` | Prepared production Compose. Not a deployment record. |
| `compose.dokploy.yaml`, `compose.consumer.dokploy.yaml`, `compose.enben-staging.dokploy.yaml` | Host Compose definitions. Not proof those hosts run this SHA. |
| `docs/adr/` | ADR 001 through ADR 021. There is no ADR 022 in this checkout. |
| `docs/runbooks/` | Operator procedures. |
| `docs/qa/` | Dated evidence. A passing note there applies only to the revision it names. |
| `docs/production-readiness/` | 72-hour mission maps. The live clock is on the evidence branch, not this file tree alone. |
| `docs/cursor-handoff/` | This package. |
| `local-archive/` | Gitignored private workstation collection. Do not commit it. Do not paste `local-archive/sources/operations/` into Git. |
| `.cursor/rules/identity.mdc` | Always-on identity rule. |
| `.cursor/rules/frontend.mdc` | UI rules when web files are in context. |

`pnpm-workspace.yaml` includes `apps/*`, `packages/*`, and `examples/*`. `packages/` was absent.

## API shape

`apps/api/src/main.ts` defines a single `ApiController` and wires stores at startup. There are no `*.module.ts` files. Adding a Nest module tree would be a structural change, not a cleanup.

Startup loads `config()`, creates the identity pool, discovers the issuer JWKS with a 5-second timeout (`apps/api/src/auth.ts`), and builds stores. `GET /health/live` returns `{status, version}` without the database. `version` is `GIT_SHA` or `local` (`apps/api/src/config.ts`). `GET /health/ready` runs `SELECT 1` and returns 503 when the pool fails.

Required environment, from `config()`: `OIDC_ISSUER` (HTTPS, or HTTP only for `localhost` / `127.0.0.1`, no trailing slash), `ALLOWED_CLIENT_IDS`, `OIDC_API_AUDIENCE`, `DATABASE_URL`. Optional: `PORT` (default 3001), `GIT_SHA`, `OPERATOR_MFA_REQUIRED` (`true` or `false` only).

Token rules in `tokenVerifier` / `validateClaims`:

- RS256, issuer, audience, required `exp`.
- `azp` must be allowed. Allowance is the client registry when the callback is used, otherwise the transitional allowlist.
- `sub` is required and is not the person ID.
- A present `iat` must be a safe integer and not more than 5 seconds in the future. Absent legacy `iat` is kept distinct from a malformed `iat`.
- A present `sid` must be a non-empty string. A malformed `sid` is rejected rather than ignored.
- `acr` is copied when it is a string. Operator step-up uses the string `2`.

`PostgresIdentityStore.resolve` locks `(issuer, subject)`, returns the existing person, or inserts `persons` plus `iam_subject_links` in one transaction. First mapping re-checks request authentication before commit when the actor has an expiry. Suspended people are rejected by callers with 403. A non-zero `session_not_before` rejects bearers issued earlier.

### Routes present on the controller

VERIFIED by the decorators in `apps/api/src/main.ts`. Authority details are in [docs/integration-contract-v0.1.md](../integration-contract-v0.1.md). Do not add a route that accepts a caller-selected person ID for a self-scoped read.

| Area | Methods and paths |
| --- | --- |
| Health | `GET health/live`, `GET health/ready` |
| Identity | `GET v1/me`, `GET v1/consumer-capabilities`, `POST v1/session/end`, `POST v1/backchannel-logout` |
| Peer receipts | `POST v1/peer-sessions/status`, `POST v1/peer-sessions/end` |
| Account | `GET v1/account/sessions`, `POST v1/account/sessions/:handle/end`, `GET v1/account/security-events`, `GET v1/account/application-access` |
| Contexts | `GET v1/contexts`, `GET v1/my-organizations` |
| Organizations | `POST v1/organizations`, `GET v1/organizations/:organizationId`, `GET .../overview`, `GET .../members`, `GET .../invitations`, `POST .../invitations`, `DELETE .../invitations/:invitationId`, `PATCH .../members/:personId`, `DELETE .../members/:personId` |
| Invitations | `GET v1/invitations/:invitationId`, `POST v1/invitations/:invitationId/respond` |
| Applications | `POST v1/applications`, `GET v1/applications/mine`, `GET v1/applications/mine-page`, `GET v1/applications/:applicationId/progress`, `POST .../verify-origin`, `GET v1/applications/visible`, `GET v1/application-entry`, `GET/PATCH v1/applications/:applicationId`, `POST .../cancel`, `POST .../resubmit`, `POST/GET .../grants`, `GET .../grants/export`, `DELETE .../grants/:personId` |
| Admin | `GET v1/admin/access`, people, operators, person detail, relationships, status, sessions, organizations, members, invitations, events, audit, audit export, application detail, readiness, launch, suspension, review, activation jobs and retry |

Store files next to `main.ts` match those areas: `identity.ts`, `organizations.ts`, `organization-workspace.ts`, `applications.ts`, `peer-sessions.ts`, `operators.ts`, `application-reviews.ts`, `person-controls.ts`, `application-lifecycle.ts`, `activation-jobs.ts`, `activation-worker.ts`, `application-suspension.ts`, `session-inspection.ts`, `account-sessions.ts`, `application-launch.ts`, `audit-tools.ts`, `application-grants.ts`, and the owner/operator read models. CLI entry points include `manage-operator.ts`, `provision-app.ts`, `suspend-app.ts`, and `invalidate-person-authentication-cli.ts`.

Request budgets can return 429 `request_budget_exceeded` before protected work. The subject is the verified person/client or the socket, not a forwarding header. A past CI failure expected 403 from `/v1/admin/access` and received 429 because the fixture shared a small budget. The fixture budget was raised. Production budget defaults were not the thing that changed. LEDGER in [CURRENT-WORK.md](../../CURRENT-WORK.md), 2 December 2026. Do not "fix" a 429 by raising production budgets.

## Web shape

App Router pages live under `apps/web/app/`. Server-only adapters live under `apps/web/lib/`. Shared presentation components live under `apps/web/components/`.

Verified pages include `/`, `/account`, `/identity`, `/recovery`, `/help`, `/privacy`, `/contexts`, `/security`, `/security/history`, `/sign-out`, `/apps`, `/apps/access`, `/apps/manage`, organization and invitation routes, and the `/admin` tree (people, sessions, relationships, organizations, applications, readiness, launch, suspension, activations, audit, operators).

Auth cookies, from `apps/web/lib/oidc.ts`:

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
| `006_wordpress_platform` | `applications.platform` of `web` or `wordpress`. |
| `009_platform_operators` | `platform_operator_roles`, `operator_audit_events`. Initial roles: reader and reviewer. |
| `010_application_reviews` | `application_reviews`. |
| `011_person_controls` | Role check widened to four roles. `persons.session_not_before`, status version, and status actor columns. |
| `012_application_lifecycle` | `application_lifecycle_commands`. |
| `013_activation_jobs` | `application_activation_jobs`. |
| `014_application_suspension` | Administration version and `suspended_by`. Does not modify IAM clients. |
| `015_session_inspection` | `console_session_endings`. |
| `016_application_launch` | `application_launches`, `application_launch_commands`. |
| `017_account_sessions` | `account_session_endings`, `account_security_events`. |

Person status is `active` or `suspended`. Rows are not deleted to suspend someone. IAM and identity use different databases. Do not add a foreign key from one product database to another.

The ledger says staging at one point had applied `001`–`006` and `009`–`017`. This audit did not query a live `schema_migrations` table. Confirm checksums on the host before applying anything new.

## Request flow for sign-in

1. Browser hits `/auth/login`. The web creates a PKCE flow and redirects to the issuer.
2. Keycloak authenticates the human and redirects to `/auth/callback` with a code.
3. The web server exchanges the code, validates the ID token and access token, then calls `GET /v1/me` and `GET /v1/contexts` before creating a local session. Failure creates no session. Contract rule.
4. The API verifies the bearer, resolves or creates the person, and may attach a peer-session receipt when the client sends `x-accesslobby-session-receipt: 1` and is admitted.
5. The web seals the server-side session. Protected reads must not write a cookie that can overwrite a newer session. ADR 019.
6. The peer, if any, performs its own entry check and its own resource check.

Logout has two layers. `POST /v1/session/end` records a browser-session end for the token's own `sid`. RP-initiated logout ends the issuer session in that browser. Backchannel logout lets participating servers drop matching local sessions after verifying the logout token. Receipts are checked on an interval of at most 30 seconds with outage grace strictly under 90 seconds. Peers that never opted into receipts keep their own expiry.

## Operator and activation flow

1. A private CLI grants a role to an existing person ID.
2. The operator signs in through the normal web OIDC flow. `/admin` calls `GET /v1/admin/access`.
3. Review (`application_reviewer`) records an immutable decision bound to the configuration hash. Approval leaves the application inactive.
4. An `application_operator` enqueues an activation job. The browser does not activate IAM.
5. `apps/api/src/activation-worker.ts` rechecks authority, DNS, and IAM readback, then commits activation, job success, and audit together. A failed audit rolls back. The worker is not "installed" just because the source exists. The contract says so.
6. Suspension changes registry state and deletes that app's receipts. It does not delete grants, local peer accounts, or IAM clients.

The reference consumer's activation job succeeded once at attempt 1. A later signed-in callback returned 502. LEDGER in [docs/runbooks/release-checkpoint.md](../runbooks/release-checkpoint.md). Do not requeue that job to diagnose the 502.

## Delivery flow

1. Push to `main` runs CI (`.github/workflows/ci.yml`).
2. Publish workflows produce digest-pinned images and a release identity on branch `delivery/published-evidence`. See [docs/runbooks/release-checkpoint.md](../runbooks/release-checkpoint.md).
3. `.github/workflows/promote-staging.yml` can verify that publisher without installing. Installation requires the enrolled private runner, a protected policy, and `ACCESSLOBBY_STAGING_CD_ENABLED`. The runbook says the last operator report left that switch false. ATTRIBUTED via the runbook and PR 140. This audit did not read the GitHub variable.
4. Commit `135b692` adds workflow input `qualify_private` and job `qualify-private`. It runs only on `workflow_dispatch` when the input is true and the candidate job produced a source, on the private staging runner. It calls `python3 infra/operations/promote_staging.py --qualify-private`. The helper's read path refuses every call except `compose.one` for one Compose ID. It does not call `compose.update` or `compose.deploy`. Those methods exist later in the same file for the install path. VERIFIED in `.github/workflows/promote-staging.yml` and `qualify_private` / `private_qualification` in `infra/operations/promote_staging.py`. The delivery runbook says the runner group admits that workflow file at `refs/heads/main` only. This audit did not read the GitHub runner-group setting. Do not dispatch this input from the pull request.

The qualification constants are already committed in `promote_staging.py`: Compose ID `JmgbKJWsIDLQmmJ4aiC-3` and environment ID `CHKa4alsMLuQ9domokuKM`. `DOKPLOY_STAGING_COMPOSE_ID` must equal that Compose ID or the job fails closed. Changing the constant retargets the job. The receipt may include image references and the four policy flags `PUBLIC_REGISTRATION_ENABLED`, `IAM_VERIFY_EMAIL`, `IAM_RESET_PASSWORD_ENABLED`, and `OPERATOR_MFA_REQUIRED`. It is still not a place to put the API key.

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

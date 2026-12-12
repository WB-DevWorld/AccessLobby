# Development guide

[Shared memory](README.md) · [Current evidence](IMPLEMENTATION_STATUS.md) · [Decisions](DECISIONS_LOG.md)

Use only a disposable local environment for these commands. The [work record](../../CURRENT-WORK.md#handoff-reconciliation) distinguishes executed tests from instructions. No local server, deployment or account change is implied.

## Prerequisites

The [root guide](../../README.md) calls for Node 24, pnpm 11.19.0, Docker Compose, Python 3. Dockerfiles pin Node `24.22.3`. CI uses `ubuntu-24.04` or `ubuntu-latest` and PostgreSQL `17.11`. WordPress work needs PHP 8.3+ and Composer inside `integrations/wordpress/`. Actionlint `1.7.12` is what CI installs for workflow lint.

## Configure

1. Copy `.env.example` to `.env`. Fill distinct values for `IAM_DB_PASSWORD`, `IDENTITY_DB_PASSWORD`, `IAM_ADMIN_USERNAME`, `IAM_ADMIN_PASSWORD`, and a random 32-byte `SESSION_SECRET`. Do not commit `.env`. `.gitignore` ignores `.env` and `.env.*` except `.env.example`.
2. All three switches `PUBLIC_REGISTRATION_ENABLED`, `IAM_VERIFY_EMAIL` and `IAM_RESET_PASSWORD_ENABLED` default to false. Keep verification and reset off until SMTP is configured and tested. Review registration separately before opening it.
3. `OIDC_ISSUER` for local development is `http://localhost:8080/realms/accesslobby-first-party`. `OIDC_CLIENT_ID` is `accesslobby-web`. `OIDC_API_AUDIENCE` is `accesslobby-api`. `DATABASE_URL` in the example points at `localhost:5433`. Replace the `REPLACE` placeholder with the URL-encoded local identity database password. Use the format in [.env.example](../../.env.example) for the session secret.
4. `OPERATOR_MFA_REQUIRED` is read by `apps/api/src/config.ts` and is **not** in `.env.example`. Unset means false. Set it only when the engine actually issues `acr` `2` and operators can enroll. ADR 021 and the privileged-MFA runbook still gate that claim.
5. Render the realm from the template. The README command is `python3 infra/scripts/render-realm.py` after exporting `.env`. Output goes to `infra/keycloak/generated/`, which is gitignored. An import does not update an existing realm. The one-shot `iam-config` runs [reconcile-realm.sh](../../infra/keycloak/reconcile-realm.sh) for realm settings. Client registration is covered by [consumer onboarding](../consumer-onboarding.md).

Never put production passwords, Dokploy keys, or SMTP credentials in the repository, in issues, or in this handoff.

## Run locally

Use the root of a clean checkout. Load only trusted local variables in each terminal. Review `.env` before using shell export. Check that the database URL and issuer refer to this local stack. For Bash, load the reviewed local settings in each shell and render once before starting Compose.

```bash
set -a
source ./.env
set +a
python3 infra/scripts/render-realm.py
```

If the selected IAM image is already available, use the normal Compose file below. For a fresh build follow [verified build input preparation](../../infra/keycloak/source-build/README.md) first. With `iam_build_root` set to the verified bundle root, build the named `source_build_inputs` context through the overlay.

```sh
export IAM_BUILD_INPUTS_DIR="$iam_build_root/inputs"
docker compose --env-file .env -f infra/compose.local.yaml -f infra/compose.iam-build.yaml build iam
```

Start dependencies and confirm both databases and issuer discovery are ready before migrating. Check one-shot realm configuration for errors. Run the API and web dev servers in separate terminals after setup.

```sh
docker compose --env-file .env -f infra/compose.local.yaml up -d
docker compose --env-file .env -f infra/compose.local.yaml ps -a
pnpm install --frozen-lockfile
pnpm --filter @accesslobby/api migrate
```

| Shell | Command | Readback |
| --- | --- | --- |
| A | `pnpm --filter @accesslobby/api dev` | Check `http://localhost:3001/health/live` and `/health/ready`. Inspect version and database readiness separately. |
| B | `pnpm --filter @accesslobby/web dev` | Open `http://localhost:3000`. Verify sign-in, a protected read and sign-out with disposable accounts. |

To stop, interrupt each dev server and run `docker compose --env-file .env -f infra/compose.local.yaml stop` for that local project. Keep the local volumes unless a reset is explicitly intended.

Web listens on `0.0.0.0` via `next dev`. The README says to visit `http://localhost:3000`. API default port is 3001. Compose does not start the API or the web. Keycloak local mode is `start-dev`.

Reference consumer, from its README, listens on port 4000 when started with the environment block in `examples/reference-consumer/README.md`. Its sessions are in memory.

Use `pnpm install --frozen-lockfile` even if an earlier checkout had dependencies installed.

## Build, typecheck, and test

### Root scripts in `package.json`

For integration tests, provision a **disposable PostgreSQL 17.11 database** with permission to create and drop schemas. In a dedicated test shell, set `DATABASE_URL` and `TEST_DATABASE_URL` to the disposable database as in [CI](../../.github/workflows/ci.yml). Run the API migrations on that target first. The [test helper](../../apps/api/test/isolated-database.ts) requires `TEST_DATABASE_URL`. Some tests skip without it and others fail. Never use retained identity or IAM data for these tests.

```sh
pnpm --filter @accesslobby/api migrate
pnpm typecheck
pnpm test
pnpm build
pnpm lint
```

`lint` for the API and web packages is `tsc --noEmit`, the same check as `typecheck`. There is no separate ESLint script in those manifests.

### Python suites from [CONTRIBUTING.md](../../CONTRIBUTING.md)

```sh
python3 -m unittest discover -s infra/scripts -p 'test_*.py'
python3 -m unittest discover -s infra/operations -p 'test_*.py' -v
```

### Staging candidate checks

```sh
python3 -m unittest discover -s infra/scripts -p test_staging_candidate.py
```

### IAM runtime lock

```sh
python3 -m unittest discover -s infra/keycloak/runtime -p 'test_*.py' -q
python3 infra/keycloak/runtime/verify_lock.py
```

### WordPress plugin

Change to [integrations/wordpress](../../integrations/wordpress/README.md) first.

```sh
composer install --no-interaction
python3 scripts/prefix-jwt.py
composer test
composer analyze
python3 scripts/package.py --output dist/accesslobby-sso-0.1.0-alpha.10.zip
```

Run that inside `integrations/wordpress/`. The zip is a release artifact. Do not treat a local zip as a qualified estate rollout.

### Hosted workflows

| File | Role |
| --- | --- |
| `.github/workflows/ci.yml` | Fast checks, native PostgreSQL inspection, application verify, IAM smoke, private IAM console. |
| `.github/workflows/keycloak-theme.yml` | Theme. |
| `.github/workflows/wordpress.yml` | Plugin matrix. |
| `.github/workflows/publish.yml` | Immutable application images. |
| `.github/workflows/publish-iam.yml` | IAM publication. |
| `.github/workflows/promote-staging.yml` | Candidate verification, manual private comparison, pin and install. |
| `.github/workflows/rehearse-release.yml` | Weekly evidence-branch rehearsal. |
| `.github/workflows/staging-preflight.yml` | Public preflight. |
| `.github/workflows/pwa-staging-browser.yml` | PWA browser job. |
| `.github/workflows/private-operator-tools.yml` | Operator tools. |
| `.github/workflows/iam-build-inputs-qualification.yml` | IAM input qualification. |

See [image audit history](IMPLEMENTATION_STATUS.md#image-audit-history) for PR 139 and the scope of the hosted failure.

## Debug

- **API identity bugs** — start at `apps/api/src/auth.ts` and `apps/api/src/identity.ts`, then the store the route calls. The route list is in [ARCHITECTURE.md](ARCHITECTURE.md).
- **Web session bugs** — `apps/web/lib/oidc.ts`, then `apps/web/app/auth/callback/route.ts`. If a protected page writes a cookie, read ADR 019 before changing it.
- **401 versus 403 versus 409 versus 429** — 401 is authentication, 403 is a person or role denial, 409 is a stale version or conflicting review, 429 requires reading the error code. Distinguish `request_budget_exceeded` from `session_receipt_limit` in [peer-sessions.ts](../../apps/api/src/peer-sessions.ts) and `too_many_application_requests` in [applications.ts](../../apps/api/src/applications.ts).
- **Discovery failures at startup** — the API aborts issuer discovery after 5 seconds. A recovery lab whose issuer is slow or whose TLS name does not match will not become ready. That timeout is in `apps/api/src/auth.ts`.
- **Migration errors** — compare the database `schema_migrations` versions with `apps/api/src/migration-files.ts`. Do not add `007` or `008`.
- **WordPress** — use `integrations/wordpress/docs/troubleshooting.md`. Do not point the plugin at another site's database.
- **Operator access denied** — Organization ownership conveys no platform role. Verify the person and effective database role separately.
- **PWA serving stale private pages** — investigate the worker immediately. The offline shell must stay neutral.

UI changes need a browser pass at desktop and mobile widths, including the empty, error, and signed-out states. Keyboard focus must stay visible. The frontend rule is `.cursor/rules/frontend.mdc`.

## Git and review workflow

- Start new work from freshly verified `origin/main`. Preserve existing PR work on its proper base.
- One outcome per pull request. Include schema, API, UI, tests, and recovery when the outcome needs all of them.
- Pull-request body must say `Closes #N`, `Relates to #N`, or `No issue` with a reason. Use `Closes` only when the definition of done is complete.
- After merge, update partial issues with the remaining gate. Do not let GitHub auto-close an umbrella issue that is only partly done.
- Do not commit `.env`, `infra/keycloak/generated/`, `local-archive/`, dumps, or `artifacts/`.
- Do not force-push `main` or delete protected branches. Re-check the live ruleset before relying on it. Issue 2 is still open.
- Follow [SESSION END](README.md#session-end) in the same change, including the work record, implementation checkpoint and any decision or guide changes.
- The template is `.github/pull_request_template.md`.

## Deploy

Deployment is not a local command in this guide.

1. Qualify CI on the exact SHA.
2. Publish immutable images. Record the identity on `delivery/published-evidence`.
3. Compare that packet with the installed pins. The 5 December checkpoint and the 11 December public health SHA are different. Refresh the checkpoint from the protected host before any install.
4. Staging install goes through [docs/runbooks/staging-delivery-workflow.md](../runbooks/staging-delivery-workflow.md) and the private runner. Leave `ACCESSLOBBY_STAGING_CD_ENABLED` false until enrollment and a recovery rehearsal are accepted.
5. Review [the private comparison](../runbooks/staging-delivery-workflow.md#interpret-a-private-qualification) independently. Verify source, specific permission, runner enrollment and mutually exclusive dispatch inputs before any operator action. Keep promotion off for qualification.
6. Production stays **NO_GO** until issue 10's backup, restore, rollback, monitoring, and consumer evidence exist for the candidate that would actually ship. `infra/compose.production.yaml` only defines a baseline.

Before any host work consult [docs/runbooks/deployment.md](../runbooks/deployment.md), [docs/runbooks/recovery.md](../runbooks/recovery.md), [docs/runbooks/production-operations.md](../runbooks/production-operations.md), [docs/runbooks/operator-console.md](../runbooks/operator-console.md), [docs/runbooks/privileged-mfa.md](../runbooks/privileged-mfa.md), [docs/runbooks/iam-security-upgrade.md](../runbooks/iam-security-upgrade.md).

## Conventions

- The [API package](../../apps/api/package.json) declares `"type": "module"`. TypeScript compiles to ESM. Use `.js` suffixes in local imports.
- SQL is hand-written and ordered. The runner is `apps/api/src/migration-runner.ts`.
- Contracts are versioned strings such as `accesslobby.identity.v0.1`. Adding an optional field is non-breaking. Changing the person ID or the audience needs a new contract.
- Errors returned to browsers are categorical codes. Keep upstream exception text private.
- Comments in hot paths explain invariants (cookie overwrite, legacy `iat`, first-party grant exception). Read them before simplifying.
- UI copy must name the real task and the real denial. Do not invent trust scores, analytics, or verification badges. The UI pack forbids it.
- Read matching Next.js documentation under `node_modules/next/dist/docs/` when installed. The root instructions and [frontend rule](../../.cursor/rules/frontend.mdc) travel with Git.

## Private material

Follow the [workspace guide](../../WORKSPACE-GUIDE.md). Keep secrets and historical archives outside the worktree and Docker contexts.

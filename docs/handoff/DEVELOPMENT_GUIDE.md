# Development guide

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Current status](STATUS.md) · [Decisions](DECISIONS_LOG.md)

Use only a disposable local environment for these commands. No deployment or account change is implied.

**Checked on 24 December 2026** at `a83a82f`: install, typecheck, build, migrations, all TypeScript tests and the three Python suites ran as written below. ESLint and the WordPress tests ran too. Not checked in that run: the Docker Compose start and the IAM image build, which CI does itself.

## Prerequisites

The [root guide](../../README.md) calls for Node 24, pnpm 11.19.0, Docker Compose, Python 3. The exact Node version is in the Dockerfiles, the PostgreSQL version in the Compose files. WordPress work needs PHP 8.3+ and Composer inside `integrations/wordpress/`. Actionlint `1.7.12` is what CI installs for workflow lint.

## Configure

1. Copy `.env.example` to `.env`. Fill distinct values for `IAM_DB_PASSWORD`, `IDENTITY_DB_PASSWORD`, `IAM_ADMIN_USERNAME`, `IAM_ADMIN_PASSWORD`, and a random 32-byte `SESSION_SECRET`. Do not commit `.env`. `.gitignore` ignores `.env` and `.env.*` except `.env.example`.
2. All three switches `PUBLIC_REGISTRATION_ENABLED`, `IAM_VERIFY_EMAIL` and `IAM_RESET_PASSWORD_ENABLED` default to false. Keep verification and reset off until SMTP is configured and tested. Review registration separately before opening it.
3. `OIDC_ISSUER` for local development is `http://localhost:8080/realms/accesslobby-first-party`. `OIDC_CLIENT_ID` is `accesslobby-web`. `OIDC_API_AUDIENCE` is `accesslobby-api`. `DATABASE_URL` in the example points at `localhost:5433`. Replace the `REPLACE` placeholder with the URL-encoded local identity database password. Use the format in [.env.example](../../.env.example) for the session secret.
4. `OPERATOR_MFA_REQUIRED` is read by `apps/api/src/config.ts` and is **not** in `.env.example`. Unset means false. With `true`, the operator console asks for a second sign-in step ([MFA-001](DECISIONS_LOG.md#mfa-001)), so set it only when your local operator has one.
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

For integration tests, provision a **disposable PostgreSQL 17.12 database** with permission to create and drop schemas. In a dedicated test shell, set `DATABASE_URL` and `TEST_DATABASE_URL` to the disposable database as in [CI](../../.github/workflows/ci.yml). Run the API migrations on that target first. The [test helper](../../apps/api/test/isolated-database.ts) requires `TEST_DATABASE_URL`. Some tests skip without it and others fail. Never use retained identity or IAM data for these tests.

```sh
pnpm --filter @accesslobby/api migrate
pnpm typecheck
pnpm test
pnpm build
pnpm lint
```

`pnpm lint` only repeats the type check. ESLint has its own folder and lock file, outside the workspace:

```sh
npm ci --prefix infra/lint --ignore-scripts
npm run --prefix infra/lint lint
```

If tests that run in parallel stop with "out of shared memory", start PostgreSQL with `max_locks_per_transaction=512`.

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

### PHP and Python code kits

```sh
(cd packages/php-kit && composer install && composer test && composer analyze)
(cd packages/python-kit && pip install -r requirements-test.txt -e . && python -m unittest discover -s tests && mypy --strict src)
```

### WordPress plugin

Change to [integrations/wordpress](../../integrations/wordpress/README.md) first.

```sh
composer install --no-interaction
python3 scripts/prefix-jwt.py
composer test
composer analyze
python3 scripts/package.py --output dist/accesslobby-sso-0.2.0-beta.1.zip
```

Run that inside `integrations/wordpress/`. The zip is a release artifact. Do not treat a local zip as a qualified estate rollout.

### Hosted workflows

| File in `.github/workflows/` | Starts | Does |
| --- | --- | --- |
| `ci.yml` | Pull request, merge queue, main | Every test, browser journey and image check. `verify` and `iam-smoke` are required to merge |
| `codeql.yml` | Pull request, main, weekly | Static security analysis |
| `keycloak-theme.yml` | Pull request, main | Builds the sign-in image and checks its pages |
| `wordpress.yml` | Changes to the plugin, API or sign-in files | Plugin tests on several PHP versions and real test sites |
| `code-kits.yml` | Changes to the PHP or Python kit | Their tests on the oldest and newest supported versions |
| `database-image.yml` | Changes to the three-server files | Takeover rehearsal, then publishes the database image |
| `private-operator-tools.yml` | Changes to operator tools | Tests them |
| `publish.yml`, `publish-iam.yml` | After a green main | Publish and scan images, write the release identity |
| `promote-staging.yml` | After publishing | Backs up, installs on staging, reports |
| `release-components.yml` | After publishing | [Lists and signs](../runbooks/release-components.md) the components of the five images |
| `image-report.yml` | Every month | Counts our stored images at GitHub and their age; deletes nothing ([RET-001](decisions/RET-001.md)) |
| `wordpress-download.yml` | After a staging install | Checks the plugin download |
| `promote-production.yml` | By hand | Production, after the owner's yes |
| `signed-in-staging-walk.yml` | By hand, after a staging install | [Signed-in journeys](../runbooks/signed-in-journeys.md) with two test accounts |
| `public-uptime.yml`, `sign-in-journey.yml` | On a schedule | [Outside checks](../runbooks/public-uptime.md) |
| `rehearse-release.yml` | Weekly | Checks that a retained release can still be verified |
| `staging-deploy-timing.yml`, `staging-preflight.yml` | By hand | Time an install; check the public addresses |
| `pwa-staging-browser.yml`, `iam-build-inputs-qualification.yml` | Rarely | Installed-app check; archived own IAM build |

What each kind of test proves is in the [testing strategy](TESTING_STRATEGY.md).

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
- Do not force-push `main` or delete protected branches. A ruleset enforces this, and main merges only through the [merge queue](DECISIONS_LOG.md#del-001).
- Follow [SESSION END](README.md#session-end), and update the documents your change affects ([documentation maintenance](DOCUMENTATION_MAINTENANCE.md)).
- The template is `.github/pull_request_template.md`.

## Deploy

You do not deploy from your computer.

1. Queue a green pull request. The queue tests the merged result, main publishes the images, and staging installs itself ([how it works](../runbooks/staging-auto-promotion.md)). Pause that with the repository variable `ACCESSLOBBY_STAGING_CD_ENABLED=false`.
2. Read the release report of the run. It says what was installed and what was only published.
3. Production is a separate step by hand after the owner says yes to that release ([go-live runbook](../runbooks/go-live-accesslobby-com.md), [GOV-001](DECISIONS_LOG.md#gov-001)).

How to run, watch, back up and repair a live system: [operations guide](OPERATIONS_GUIDE.md). Before any host work consult [docs/runbooks/deployment.md](../runbooks/deployment.md), [docs/runbooks/recovery.md](../runbooks/recovery.md), [docs/runbooks/production-operations.md](../runbooks/production-operations.md), [docs/runbooks/operator-console.md](../runbooks/operator-console.md), [docs/runbooks/privileged-mfa.md](../runbooks/privileged-mfa.md), [docs/runbooks/iam-security-upgrade.md](../runbooks/iam-security-upgrade.md).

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

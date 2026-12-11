# Development guide

Read [README.md](README.md) first. Commands below are the repository's own instructions. **This audit did not run them.** A step is untested here until you run it and record the result. Do not report a green local start, test suite, or deployment from this file alone.

## Prerequisites

From [README.md](../../README.md): Node 24, pnpm 11.19.0, Docker Compose, Python 3. Dockerfiles pin Node `24.22.3`. CI uses `ubuntu-24.04` or `ubuntu-latest` and PostgreSQL `17.11`. WordPress work needs PHP 8.3+ and Composer inside `integrations/wordpress/`. Actionlint `1.7.12` is what CI installs for workflow lint. This machine's versions were not recorded.

## Configure

1. Copy `.env.example` to `.env`. Fill distinct values for `IAM_DB_PASSWORD`, `IDENTITY_DB_PASSWORD`, `IAM_ADMIN_USERNAME`, `IAM_ADMIN_PASSWORD`, and a random 32-byte `SESSION_SECRET`. Do not commit `.env`. `.gitignore` ignores `.env` and `.env.*` except `.env.example`.
2. Leave `PUBLIC_REGISTRATION_ENABLED`, `IAM_VERIFY_EMAIL`, and `IAM_RESET_PASSWORD_ENABLED` false until a real SMTP server is configured. The example file says this.
3. `OIDC_ISSUER` for local development is `http://localhost:8080/realms/accesslobby-first-party`. `OIDC_CLIENT_ID` is `accesslobby-web`. `OIDC_API_AUDIENCE` is `accesslobby-api`. `DATABASE_URL` in the example points at `127.0.0.1:5433`.
4. `OPERATOR_MFA_REQUIRED` is read by `apps/api/src/config.ts` and is **not** in `.env.example`. Unset means false. Set it only when the engine actually issues `acr` `2` and operators can enroll. ADR 021 and the privileged-MFA runbook still gate that claim.
5. Render the realm from the template. The README command is `python3 infra/scripts/render-realm.py` after exporting `.env`. Output goes to `infra/keycloak/generated/`, which is gitignored. An import does not update an existing realm. Use the reconciler described in [docs/consumer-onboarding.md](../consumer-onboarding.md).

Never put production passwords, Dokploy keys, or SMTP credentials in the repository, in issues, or in this handoff.

## Run locally

README sequence, untested in this audit:

```sh
docker compose --env-file .env -f infra/compose.local.yaml up -d
pnpm install --frozen-lockfile
pnpm --filter @accesslobby/api migrate
pnpm --filter @accesslobby/api dev
pnpm --filter @accesslobby/web dev
```

Web listens on `0.0.0.0` via `next dev`. The README says to visit `http://localhost:3000`. API default port is 3001. Compose does not start the API or the web. Keycloak local mode is `start-dev`.

Reference consumer, from its README, listens on port 4000 when started with the environment block in `examples/reference-consumer/README.md`. Its sessions are in memory.

`node_modules/` was present in this workspace. That does not prove the install is complete or that the lockfile matches. Use `pnpm install --frozen-lockfile` rather than floating installs.

## Build, typecheck, and test

Root scripts in `package.json`:

```sh
pnpm typecheck
pnpm test
pnpm build
pnpm lint
```

`lint` for the API and web packages is `tsc --noEmit`, the same check as `typecheck`. There is no separate ESLint script in those manifests.

Python, from [CONTRIBUTING.md](../../CONTRIBUTING.md):

```sh
python3 -m unittest discover -s infra/scripts -p 'test_*.py'
python3 -m unittest discover -s infra/operations -p 'test_*.py' -v
```

Staging candidate checks named by the delivery runbook:

```sh
python3 -m unittest discover -s infra/scripts -p test_staging_candidate.py
```

IAM runtime lock:

```sh
python3 infra/keycloak/runtime/verify_lock.py
```

WordPress, from `integrations/wordpress/README.md`:

```sh
composer install --no-interaction
python3 scripts/prefix-jwt.py
composer test
composer analyze
python3 scripts/package.py --output dist/accesslobby-sso-0.1.0-alpha.9.zip
```

Run that inside `integrations/wordpress/`. The zip is a release artifact. Do not treat a local zip as a qualified estate rollout.

CI is the source of hosted proof. Workflows:

| File | Role |
| --- | --- |
| `.github/workflows/ci.yml` | Fast checks, native PostgreSQL inspection, application verify, IAM smoke, private IAM console. |
| `.github/workflows/keycloak-theme.yml` | Theme. |
| `.github/workflows/wordpress.yml` | Plugin matrix. |
| `.github/workflows/publish.yml` | Immutable application images. |
| `.github/workflows/publish-iam.yml` | IAM publication. |
| `.github/workflows/promote-staging.yml` | Candidate verification, optional read-only qualification, pin, and install. |
| `.github/workflows/rehearse-release.yml` | Weekly evidence-branch rehearsal. |
| `.github/workflows/staging-preflight.yml` | Public preflight. |
| `.github/workflows/pwa-staging-browser.yml` | PWA browser job. |
| `.github/workflows/private-operator-tools.yml` | Operator tools. |
| `.github/workflows/iam-build-inputs-qualification.yml` | IAM input qualification. |

PR 139's hosted result on 9 December 2026 is in [ISSUES_AND_KNOWN_LIMITATIONS.md](ISSUES_AND_KNOWN_LIMITATIONS.md). Do not describe that run as green.

## Debug

- API identity bugs: start at `apps/api/src/auth.ts` and `apps/api/src/identity.ts`, then the store the route calls. The route list is in [ARCHITECTURE.md](ARCHITECTURE.md).
- Web session bugs: `apps/web/lib/oidc.ts`, then `apps/web/app/auth/callback/route.ts`. If a protected page writes a cookie, read ADR 019 before changing it.
- 401 versus 403 versus 409 versus 429: 401 is authentication, 403 is a person or role denial, 409 is a stale version or conflicting review, 429 is the request budget. Do not map 429 to "the user lacks a role."
- Discovery failures at startup: the API aborts issuer discovery after 5 seconds. A recovery lab whose issuer is slow or whose TLS name does not match will not become ready. That timeout is in `apps/api/src/auth.ts`.
- Migration errors: compare the database `schema_migrations` versions with `apps/api/src/migration-files.ts`. Do not add `007` or `008`.
- WordPress: use `integrations/wordpress/docs/troubleshooting.md`. Do not point the plugin at another site's database.
- Operator "access denied" for a person who is an organization owner: that is expected. Platform roles are separate.
- PWA serving stale private pages: treat it as a defect in the worker, not as a cache tuning task. The offline shell must stay neutral.

UI changes need a browser pass at desktop and mobile widths, including the empty, error, and signed-out states. Keyboard focus must stay visible. The frontend rule is `.cursor/rules/frontend.mdc`. This audit did not open the app in a browser beyond the public home HTTP status.

## Git and review workflow

- Work on a branch from current `origin/main`, not from local `main`.
- One outcome per pull request. Include schema, API, UI, tests, and recovery when the outcome needs all of them.
- Pull-request body must say `Closes #N`, `Relates to #N`, or `No issue` with a reason. Use `Closes` only when the definition of done is complete.
- After merge, update partial issues with the remaining gate. Do not let GitHub auto-close an umbrella issue that is only partly done.
- Do not commit `.env`, `infra/keycloak/generated/`, `local-archive/`, dumps, or `artifacts/`.
- Do not force-push `main` or delete protected branches. The September facts file describes a ruleset. Re-check the live ruleset before relying on it. Issue 2 is still open.
- Update [CURRENT-WORK.md](../../CURRENT-WORK.md) and the relevant file in `docs/cursor-handoff/` in the same change as the behavior change.
- The template is `.github/pull_request_template.md`.

## Deploy

Deployment is not a local command in this guide.

1. Qualify CI on the exact SHA.
2. Publish immutable images. Record the identity on `delivery/published-evidence`.
3. Compare that packet with the installed pins. The 5 December checkpoint and the 11 December public health SHA are different. Refresh the checkpoint from the protected host before any install.
4. Staging install goes through [docs/runbooks/staging-delivery-workflow.md](../runbooks/staging-delivery-workflow.md) and the private runner. Leave `ACCESSLOBBY_STAGING_CD_ENABLED` false until enrollment and a recovery rehearsal are accepted.
5. The read-only qualification job on this branch may run only after the workflow file is on `main`, from Actions on `main`, with `qualify_private` set, and only against the enrolled Compose service. It must not be used as a deploy button.
6. Production stays **NO_GO** until issue 10's backup, restore, rollback, monitoring, and consumer evidence exist for the candidate that would actually ship. `infra/compose.production.yaml` is a baseline file, not that evidence.

Operator procedures worth reading before any host work: [docs/runbooks/deployment.md](../runbooks/deployment.md), [docs/runbooks/recovery.md](../runbooks/recovery.md), [docs/runbooks/production-operations.md](../runbooks/production-operations.md), [docs/runbooks/operator-console.md](../runbooks/operator-console.md), [docs/runbooks/privileged-mfa.md](../runbooks/privileged-mfa.md), [docs/runbooks/iam-security-upgrade.md](../runbooks/iam-security-upgrade.md).

## Conventions

- TypeScript ESM in the API (`"type": "module"`). Imports use `.js` suffixes in `main.ts` because the project compiles to ESM.
- SQL is hand-written and ordered. The runner is `apps/api/src/migration-runner.ts`.
- Contracts are versioned strings such as `accesslobby.identity.v0.1`. Adding an optional field is non-breaking. Changing the person ID or the audience needs a new contract.
- Errors returned to browsers are categorical codes, not upstream exception text.
- Comments in hot paths explain invariants (cookie overwrite, legacy `iat`, first-party grant exception). Read them before simplifying.
- UI copy must name the real task and the real denial. Do not invent trust scores, analytics, or verification badges. The UI pack forbids it.
- Next.js 16 in this repo may not match older Next.js habits. Read `apps/web/AGENTS.md` and the matching `node_modules/next/dist/docs/` notes before using a removed API.

## Private material

`local-archive/README.md` explains the gitignored collection. Use it only to find a historical export. Do not treat it as the product. Do not open or copy credential notes into the handoff. The excluded folder `C:\Users\Jane\Desktop\Learning 2026\AccessLobby` stays closed.

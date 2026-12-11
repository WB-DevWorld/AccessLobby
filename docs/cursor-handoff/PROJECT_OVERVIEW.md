# Project overview

Read [README.md](README.md) first. This file states what AccessLobby is for, who uses it, and which technologies the checkout actually contains. Product boundaries are SOURCE-CONFIRMED in [PROJECT-CONSTITUTION.md](../../PROJECT-CONSTITUTION.md). Realm topology and some lifecycle details remain provisional in the ADRs.

## Problem

People need one human sign-in they can reuse across independent applications. Those applications must not share databases, and they must not treat an email address or an IAM subject as the permanent person. AccessLobby sits between the IAM engine and the applications. It proves who the person is. Each application decides what that person may do.

POII and DonLoft are intended later adopters. They are not dependencies of this repository. Issues [8](https://github.com/WB-DevWorld/AccessLobby/issues/8) and [9](https://github.com/WB-DevWorld/AccessLobby/issues/9) are open. No adoption is claimed.

## Objectives

- Give each human a durable AccessLobby person UUID that survives email and credential changes.
- Map a verified `(issuer, subject)` pair to that UUID exactly once.
- Let any compatible application sign in with OIDC Authorization Code and PKCE, then call `GET /v1/me`.
- Keep membership, application admission, and resource authorization as three different checks.
- Give operators explicit database-backed roles for inspection, review, person controls, and application activation.
- Support a controlled WordPress pilot without taking over WordPress users, roles, or commerce data.
- Ship the first-party web app as an installable PWA whose offline shell never authenticates anyone. That owner decision is in [SOURCE-OF-TRUTH.md](../../SOURCE-OF-TRUTH.md) and [docs/standards/PWA.md](../standards/PWA.md).

## Scope that is in this repository

| In scope | Out of scope |
| --- | --- |
| NestJS identity API, Next.js web app, reference consumer, WordPress plugin, Keycloak theme and owned IAM build, Compose and operator tooling | POII and DonLoft implementations |
| First-party realm `accesslobby-first-party` per environment | A finished global realm topology. ADR 002 is provisional. |
| AccessLobby's own authentication. Upstream social login and brokered enterprise login are excluded by ADR 021. | Machine, SAML, and enterprise federation profiles. The contract defers them. |
| First-party application registry, review, private activation, grants, suspension | External publishers. ADR 013 kept first-party delivery independent of the closed external preview. Migrations `007` and `008` stay reserved. |
| Staging delivery design and a read-only qualification job on this branch | Production promotion. Issue [10](https://github.com/WB-DevWorld/AccessLobby/issues/10) is open. |

The UI pack in [docs/ui/00-UI-IMPLEMENTATION-README.md](../ui/00-UI-IMPLEMENTATION-README.md) still describes an early wave: account overview, identity profile, and recovery. The same file says the running app also has contexts, organizations, and app routes, and that those later slices were not accepted on staging merely by existing. Do not delete the later routes to "return to wave 1." Do not present visual-reference numbers as live facts.

## Users and workflows

### Person

1. Open the web app. `/` hands off to sign-in.
2. `/auth/login` starts Authorization Code + PKCE S256 against the configured issuer. `/auth/callback` validates tokens and resolves the person. `/auth/logout` offers a local sign-out and a shared sign-out. These routes are VERIFIED to exist at `apps/web/app/auth/`.
3. A person with only a personal context lands on `/account`. A person with organization memberships or pending invitations lands on `/contexts` and chooses. That routing rule is in the integration contract. This audit did not sign in.
4. The person can open `/identity`, `/recovery`, `/security`, `/security/history`, `/apps`, organization pages, and invitation pages. Those `page.tsx` files exist. Which of them are accepted on the installed release is a separate gate. See [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md).
5. Sign-out of "this app only" clears the local session. "All connected apps" also starts RP-initiated logout. Participating peers must implement backchannel logout. An all-apps choice is not all devices. Contract text, not a live test.

Account lifecycle issue [25](https://github.com/WB-DevWorld/AccessLobby/issues/25) and web sign-in qualification issue [6](https://github.com/WB-DevWorld/AccessLobby/issues/6) remain open. Local registration and password reset stay off until SMTP is configured. `.env.example` defaults `PUBLIC_REGISTRATION_ENABLED`, `IAM_VERIFY_EMAIL`, and `IAM_RESET_PASSWORD_ENABLED` to `false`.

### Application owner

An owner signed in as the first-party client `accesslobby-web` can request an application, prove the callback hostname with a DNS TXT challenge, see readiness, grant or revoke a person's entry, and manage invitations inside organizations they belong to. Organization membership does not grant application-entry authority. There is no public activation route. A private worker activates only after independent review and live DNS readback. The contract section "First-party application entry extension" and issue [44](https://github.com/WB-DevWorld/AccessLobby/issues/44) are the authority. Staging acceptance of that slice is not closed.

### Platform operator

Roles live in PostgreSQL, not in the access token: `support_reader`, `application_reviewer`, `identity_operator`, `application_operator`. Migration `009` created the first two. Migration `011` widened the check to all four. VERIFIED in those SQL files. Grants go through the `manage-operator` CLI (`apps/api/src/manage-operator.ts`). There is no HTTP role-grant route. The console UI is under `apps/web/app/admin/`. Operator issues [72](https://github.com/WB-DevWorld/AccessLobby/issues/72), [74](https://github.com/WB-DevWorld/AccessLobby/issues/74), [76](https://github.com/WB-DevWorld/AccessLobby/issues/76), [85](https://github.com/WB-DevWorld/AccessLobby/issues/85), and [90](https://github.com/WB-DevWorld/AccessLobby/issues/90) are open. An earlier staging rendering observation is recorded in [SOURCE-OF-TRUTH.md](../../SOURCE-OF-TRUTH.md). It does not accept later rounds.

`OPERATOR_MFA_REQUIRED=true` additionally requires access-token `acr` value `2` for `/v1/admin/*`. The default in `apps/api/src/config.ts` is false when the variable is unset. The contract says advertisement of the flag is not evidence that engine MFA is enrolled.

### Peer application

A peer registers an exact redirect URI, uses Code + PKCE, validates tokens, calls `GET /v1/me`, and stores its own mapping from `(issuer, sub, person.id)` to a local user. It must not link by email. The reference consumer in `examples/reference-consumer/` demonstrates this in memory. It is not a production app. The WordPress plugin in `integrations/wordpress/` is a separate PHP product at version `0.1.0-alpha.9` (VERIFIED in its README). Hybrid mode stays on in the mission notes. JIT and enforced mode stay off unless a later accepted runbook says otherwise. This audit did not re-read the live WordPress settings.

### Operator of the platform itself

Deployment, backup, monitoring, and IAM recovery are procedures under `docs/runbooks/` and tools under `infra/operations/`. They are not implied by a merged pull request. The staging workflow can verify a published release without installing it. This branch adds a manual read-only qualification job. It must not be dispatched until the workflow file is on `main` and the private runner enrollment exists. See [docs/runbooks/staging-delivery-workflow.md](../runbooks/staging-delivery-workflow.md).

## Technology stack

Versions below are VERIFIED from manifests on this checkout unless noted.

| Layer | Choice | Where |
| --- | --- | --- |
| Language and packages | Node 24 (Dockerfiles pin `node:24.22.3-alpine`), pnpm `11.19.0`, TypeScript `5.9.3` | Root [package.json](../../package.json), [apps/api/package.json](../../apps/api/package.json), [apps/web/package.json](../../apps/web/package.json), Dockerfiles |
| Web | Next.js `16.4.6`, React `19.2.0`, JOSE `6.2.12` | `apps/web/package.json`. `apps/web/AGENTS.md` warns that this Next.js differs from older training data. |
| API | NestJS `12.6.0` (`@nestjs/common`, `core`, `platform-express`), `pg` `8.16.3`, JOSE `6.2.12`, `tsx` `4.20.5` | `apps/api/package.json`. The API is one controller in `apps/api/src/main.ts`, not a tree of Nest modules. |
| Reference consumer | Node, JOSE `6.2.12`, no TypeScript dependency on the API | `examples/reference-consumer/package.json` |
| Database | PostgreSQL `17.11` for local IAM and identity databases | `infra/compose.local.yaml` |
| IAM candidate in source | Owned derivative `26.8.2-accesslobby.guava1` of upstream Keycloak `26.8.2`, Quarkus `3.40.1.1`, JDK 21 | `infra/keycloak/source-build/pins.json` |
| IAM reported installed | `26.7.4` in the 5 December protected observation | LEDGER in [docs/runbooks/release-checkpoint.md](../runbooks/release-checkpoint.md). Not re-checked on the host in this audit. Do not replace it from this document. |
| Gateway | nginx `1.31.10-alpine-slim` pinned by digest | `infra/iam-gateway/Dockerfile` |
| WordPress plugin | PHP `8.3+`, WordPress `6.9+`, plugin `0.1.0-alpha.9` | `integrations/wordpress/README.md`. CI matrix intent includes PHP 8.3/8.4/8.5. This audit did not run PHP. |
| Browser tests | Playwright `1.63.0` at the repo root | Root `package.json` |
| CI | GitHub Actions. `verify` joins fast Python checks, application tests, native PostgreSQL inspection, IAM smoke, and the private IAM console. | `.github/workflows/ci.yml`, [CONTRIBUTING.md](../../CONTRIBUTING.md) |
| Hosting design | Dokploy Compose files at the repo root and under `infra/`. They are not proof that a host is running this checkout. | `compose.dokploy.yaml`, `compose.consumer.dokploy.yaml`, `compose.enben-staging.dokploy.yaml`, `infra/compose.production.yaml` |

Workspace globs in `pnpm-workspace.yaml` include `packages/*`. No `packages/` directory was present in this audit.

Dependency overrides in the workspace file force minimum `body-parser`, `multer`, `qs`, `sharp`, and `source-map-js`. Do not remove them as unused noise without reading why they were pinned.

## Requirements that stay in force

- OIDC only. RS256 access tokens. Audience `accesslobby-api`. Client taken from `azp`. Positive expiry required.
- First valid `(issuer, subject)` creates a person. Later calls return the same UUID. Unique constraint plus an advisory lock. See `apps/api/src/identity.ts`.
- Peers authorize resources themselves. No cross-database foreign keys.
- Server-side web session. Tokens stay out of client components. Cookies are encrypted with `SESSION_SECRET` (`dir` / `A256GCM`) in `apps/web/lib/oidc.ts`.
- Truthful UI. Failed live calls must not fall back to fake success data. `.cursor/rules/frontend.mdc`.
- Evidence before claims. Do not say CI, backup, staging acceptance, or production is done because the code exists.

## Related reading

- [docs/MVP-0.md](../MVP-0.md) — early product cut. Later ADRs extend it. Confirm a rule against the contract before treating MVP-0 as current.
- [docs/account-types-and-workflows.md](../account-types-and-workflows.md) — actor workflows.
- [docs/consumer-onboarding.md](../consumer-onboarding.md) — how a client is registered.
- [docs/security.md](../security.md) — security notes. Read before changing auth.
- [docs/ACCESSLOBBY-MVP-RECONCILIATION.md](../ACCESSLOBBY-MVP-RECONCILIATION.md) and [docs/ACCESSLOBBY-BROADER-ROADMAP-STATUS.md](../ACCESSLOBBY-BROADER-ROADMAP-STATUS.md) — historical reconciliation. Dates matter.

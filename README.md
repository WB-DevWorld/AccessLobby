# AccessLobby

> **Matlao and CETECH shop opening, 28 December 2026.** Other teams: what AccessLobby has done, what is left and what we need from you is in the [launch status](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md), refreshed about every 15 minutes.

AccessLobby is one sign-in for people across independent applications. It gives each person a permanent ID, lets them manage their account, organizations and connected apps, and gives operators accountable controls. Each application keeps its own data and decides itself what a person may do there.

**Find any document in the [project knowledge index](PROJECT_KNOWLEDGE_INDEX.md).** To work on the project, start with [AGENTS.md](AGENTS.md) and the [current status](docs/handoff/STATUS.md).

| I want to | Go to |
| --- | --- |
| Understand the product and its limits | [Project overview](docs/handoff/PROJECT_OVERVIEW.md) |
| See how it is built | [Architecture](docs/handoff/ARCHITECTURE.md) |
| Run it on my computer | [Local start](#local-start) below, then the [development guide](docs/handoff/DEVELOPMENT_GUIDE.md) |
| Connect an application | [Peer quick start](docs/peers/README.md) and the [integration contract](docs/integration-contract-v0.1.md) |
| Operate it | [Runbooks](docs/runbooks/README.md) |
| Report a weakness | [Security policy](SECURITY.md) |
| Learn from what we did | [Knowledge for other teams](docs/handoff/KNOWLEDGE_TRANSFER.md) |

## How it works

```mermaid
flowchart LR
  P["Person"] --> W["Website<br/>Next.js"]
  P --> K["Sign-in service<br/>Keycloak"]
  W --> A["Identity API<br/>NestJS"]
  App["Connected apps"] -->|"who is this, may they enter?"| A
  App -->|"sign-in (OIDC)"| K
  A --> D[("Identity database")]
  K --> E[("Sign-in database")]
```

Keycloak checks passwords and second steps. AccessLobby's API turns a checked sign-in into a permanent person ID and holds organizations, apps, access and operator roles. Applications never share a database with it, and an email address never identifies a person.

| Folder | Holds |
| --- | --- |
| `apps/api`, `apps/web` | The API with its database migrations and workers; the website and installable app |
| `packages/`, `integrations/wordpress` | What another team uses to connect a Node.js, PHP or Python app, or a WordPress site |
| `examples/reference-consumer` | A small app that shows a correct connection |
| `infra/` | Sign-in configuration and themes, gateway, production files, operation tools and checks |
| `docs/` | [All documentation](PROJECT_KNOWLEDGE_INDEX.md) |

## Local start

You need Node 24, pnpm 11.19, Docker Compose and Python 3.

1. Copy `.env.example` to `.env`. Fill in different strong passwords and a random `SESSION_SECRET`; the file says how. Never commit `.env`.
2. `set -a; source .env; set +a; python3 infra/scripts/render-realm.py`
3. `docker compose --env-file .env -f infra/compose.local.yaml up -d`
4. `pnpm install --frozen-lockfile`
5. `pnpm --filter @accesslobby/api migrate`
6. In two terminals: `pnpm --filter @accesslobby/api dev` and `pnpm --filter @accesslobby/web dev`
7. Open `http://localhost:3000`.

The first start imports the sign-in configuration only if it does not exist yet; later changes need the steps in [consumer onboarding](docs/consumer-onboarding.md). Email verification and password reset need a mail server first.

Check your change with `pnpm typecheck`, `pnpm test` and `pnpm build`. The tests need a disposable PostgreSQL database: see the [development guide](docs/handoff/DEVELOPMENT_GUIDE.md#build-typecheck-and-test).

## Releases

Every merge to main is tested, published as fixed images and installed on staging by itself. Production changes only by hand, after the owner says yes to that release. [STATUS.md](docs/handoff/STATUS.md) says which version runs where. A merge or a green test is not proof that something is installed or accepted.

## Licence

No licence file is present, so the code is public to read but no right to reuse it is granted. The WordPress plugin declares GPL-2.0-or-later in its own files.

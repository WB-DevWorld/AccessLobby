# Project overview

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Current status](STATUS.md) · [Decisions](decisions/README.md)

What AccessLobby is, for whom, and where its limits are. Compared with main at `a83a82f` on 24 December 2026. Main is newer than production: [STATUS.md](STATUS.md) says what runs where.

## Why it exists

People should not need a new account for every application, and applications should not each build passwords, recovery and sign-in security. The easy answer, one shared user database, ties every product together and lets one mistake reach all of them.

AccessLobby takes the middle way. It proves who a person is and gives them one permanent ID. Each application keeps its own data and decides itself what that person may do.

## Objectives

- One permanent person ID that survives a new email address, a new password or a new sign-in provider.
- Any admitted application can connect with standard OpenID Connect and one versioned API.
- Three separate questions stay separate: is this person a **member** of an organization, may they **enter** this app, what may they **do** in it?
- People see and control their account, sessions, connected apps and data.
- Operators have the least power they need, every action is recorded, and dangerous ones need a second person.
- Losing AccessLobby must never lock its own operators out of recovery.

## What it offers

The website shows seven product families with their real state ([PRD-002](decisions/PRD-002.md)). The list on the website comes from [`products.ts`](../../apps/web/lib/products.ts), which is the place to read or change it.

| Family | In short | State on main |
| --- | --- | --- |
| Accounts | One account, second steps and passkeys, sessions, recovery key, download my data | Available |
| Organizations | Invitations, roles, contacts, branches and teams | Partly |
| Identity Infrastructure | Connect an app: review, keys, checks, guide, code kits for Node.js, PHP and Python, WordPress plugin (beta) | Partly |
| Trust and Governance | See and end access, deletion requests, a public trust page | Partly |
| Discovery | Directory of apps and organizations with one search, app categories, pictures and related apps, favourites | Available |
| Intelligence | Private totals for app owners and organizations, and how often their directory listing is seen | Available |
| Machine Identity | Services and AI agents with an owner, an end date and their own key | Partly |

**Built and switched off:** company staff import ([SCIM-001](decisions/SCIM-001.md)), company sign-in ([SSO-001](decisions/SSO-001.md)), everything for outside companies ([PRV-001](decisions/PRV-001.md)), results of identity and business checks ([VER-001](decisions/VER-001.md)), and AI-written descriptions ([DIR-002](decisions/DIR-002.md)). Each needs a decision or an account from the owner.

## Scope

| Inside | Outside |
| --- | --- |
| Sign-in, person IDs, account self-service | What a person may do inside an application |
| Organizations, membership, access to apps | An application's own data, files, orders and roles |
| Registering, reviewing and activating apps | Building POII, DonLoft, Matlao or the CETECH shop |
| A sign-in kit, a plugin and a sample app | Payments, licences and entitlements |
| Operating AccessLobby itself | Verifying that a company legally exists. A type or name is what its owner says it is |

AccessLobby signs people in itself. It takes no sign-in from social networks. The one exception is staff of a company the owner has approved by name ([ADR 021](../adr/021-own-authentication-policy.md), [SSO-001](decisions/SSO-001.md)).

## Who uses it

| Actor | Can | Cannot |
| --- | --- | --- |
| **Person** | Sign in, manage account, sessions, apps and data | See another person's account |
| **Organization member** | See the organization, use apps it gives them, ask for access | Change others |
| **Organization administrator** | Invite and remove members, manage apps and access | Appoint owners or administrators. If no owner can be reached, ask to become one ([OWN-003](decisions/OWN-003.md)) |
| **Organization owner** | All of that, and appoint administrators and owners | Leave as the only owner, or leave a company of three or more with fewer than two other people in charge ([OWN-004](decisions/OWN-004.md)). Work in an organization that still has one owner after 90 days: it is frozen ([OWN-006](decisions/OWN-006.md)) |
| **App manager** (a person, or an organization's owners and administrators) | Request an app, prove its domain, decide who enters, manage keys and listing | Activate it alone |
| **Operator** | One or more of the roles below | Act without a record |
| **Connected app** | Learn who signed in and whether they may enter | List people or read other apps |
| **Service or AI agent** | Sign in with its own key to the apps its owner chose | Act as a person |

Operator roles: `support_reader` reads, `application_reviewer` decides on apps, `identity_operator` manages people and suspends organizations, `application_operator` activates and suspends apps, `platform_admin` and `platform_owner` manage operators and settings ([ADR 031](../adr/031-platform-roles-and-registration-control.md)). Roles can end by themselves, and high-risk actions can need a second operator ([ROL-001](decisions/ROL-001.md), [ROL-002](decisions/ROL-002.md)). The first owner is made with a private command; nobody receives a role through a token or an organization.

More detail: [account actors and workflows](../account-types-and-workflows.md).

## The main journeys

1. **Sign in.** The website sends the person to the sign-in service and back, checks the answer, asks the API who it is, and only then creates a session.
2. **Connect an app.** Its owner requests it and proves the domain. A reviewer decides, an operator activates, and a private worker registers it.
3. **Enter an app.** The app signs the person in through AccessLobby, asks whether they may enter, and finds or creates its own local user.
4. **Give a company's people access.** The company installs an app, then gives access directly or by group, job or team, with an end date if wanted.
5. **Leave.** Sign out of one app or all of them, disconnect an app, leave an organization, ask for deletion.

Flows are drawn in the [architecture guide](ARCHITECTURE.md).

## Technology

Versions live in the manifests; this table says what and why.

| Layer | Choice | Version source |
| --- | --- | --- |
| Sign-in | Keycloak behind an nginx gateway | [`infra/keycloak/Dockerfile`](../../infra/keycloak/Dockerfile), [`infra/iam-gateway/Dockerfile`](../../infra/iam-gateway/Dockerfile) |
| API | NestJS, TypeScript, direct SQL with `pg`, `jose` for tokens | [`apps/api/package.json`](../../apps/api/package.json) |
| Website | Next.js and React, rendered on the server, installable | [`apps/web/package.json`](../../apps/web/package.json) |
| Data | PostgreSQL 17, two separate databases | [`compose.dokploy.yaml`](../../compose.dokploy.yaml) |
| WordPress | PHP 8.3 or newer, WordPress 6.9 or newer | [plugin README](../../integrations/wordpress/README.md) |
| Runtime and packages | Node 24, pnpm | [`package.json`](../../package.json) |
| Delivery | GitHub Actions, images in GitHub's registry, Dokploy with Docker Compose | [workflows](../../.github/workflows/) |

`pnpm-workspace.yaml` forces minimum versions of a few indirect packages because older ones had known flaws. Keep them until the direct packages require newer ones.

## Rules that stay in force

- OpenID Connect only, with PKCE. RS256 access tokens for the audience `accesslobby-api`, always with an expiry.
- A person is found by issuer and subject. Never by email.
- No application reads another's database, and none reads AccessLobby's.
- Tokens stay on servers. A browser holds only a sealed cookie.
- A page never shows invented data, and an outage never looks like "nothing found".
- Code that exists is not a feature that works. Say what was proven, where and when.

The [product boundaries](../../PROJECT-CONSTITUTION.md), [ownership](../../OWNERSHIP.md) and [integration contract](../integration-contract-v0.1.md) are the binding texts.

## Who connects to it

| App | State | Source |
| --- | --- | --- |
| Matlao | Pilot on production since 18 December 2026 | HISTORICAL: [history, T19](PROJECT_HISTORY.md#t19) and [STATUS.md](STATUS.md) |
| POII, DonLoft | Registered on staging; adoption tracked in issues [8](https://github.com/WB-DevWorld/AccessLobby/issues/8) and [9](https://github.com/WB-DevWorld/AccessLobby/issues/9) | HISTORICAL: [history](PROJECT_HISTORY.md) |
| CETECH shop | In preparation | HISTORICAL: [launch page](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md) |
| WordPress sites | Disposable test sites only | [WPP-001](decisions/WPP-001.md) |

# Signed-in journeys

People sign in with a real password at a real Keycloak, in a real browser. There are three runs ([JRN-001](../handoff/decisions/JRN-001.md)).

| Run | Where | When |
| --- | --- | --- |
| `signed-in-journeys.mjs` | A disposable copy: API, activation worker, website, PostgreSQL, Keycloak | Every pull request that isn't only documents, in the CI job `iam-smoke` |
| `signed-in-journey-load.mjs` | The same copy, many people at once | The same job with 1 and 10 people; by hand with 25 and 50 |
| `signed-in-staging-walk.mjs` | Staging, with two stored test accounts | By hand, after an install |

## What the journeys cover

Sign-up with a confirmed email address, signing out of one app and coming back, an organization, an emailed invitation, registering an app, proof of its domain, the operator's second step, review and activation, asking to enter the app and being let in, creating an organization on the way from the app and sharing it, two-step sign-in, signing out everywhere (the website and the app both end), signing in with a code, the silent renewal after 15 minutes, and a form sent too late.

The 15 minutes are shortened to 8 seconds for the last two, on the copy only.

Not covered: the limits on sign-in attempts in front of Keycloak ([sign-in limits](sign-in-limits.md)), passkeys and password reset (other steps of `iam-smoke`), and a real mailbox.

## Run them on your computer

You need Node.js 24, PostgreSQL 17, ports 3000 and 3001 free, and a Keycloak on `http://localhost:8080` that you can throw away. The CI job `iam-smoke` shows how to build and start one: "Build branded official-image IAM" and "Render local realm and start IAM".

```bash
pnpm install --frozen-lockfile
pnpm --filter @accesslobby/api build
pnpm --filter @accesslobby/web build
export SIGNED_IN_JOURNEYS_LOCAL=1 IAM_IMAGE=accesslobby-iam:ci
export IAM_SIGN_IN_SMOKE_BASE=http://localhost:8080
export IAM_SIGN_IN_SMOKE_ADMIN_USERNAME=... IAM_SIGN_IN_SMOKE_ADMIN_PASSWORD=...
export TEST_DATABASE_URL=postgres://...@127.0.0.1:5432/...
# Where the Keycloak container reaches your computer.
export JOURNEYS_HOST_FROM_IAM=$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}')
node infra/scripts/signed-in-journeys.mjs
node infra/scripts/signed-in-journey-load.mjs
```

Without Docker, unpack Keycloak's own release in `/opt/keycloak` with our theme and providers, and leave out `IAM_IMAGE` and `JOURNEYS_HOST_FROM_IAM`.

Both scripts refuse any address that isn't this computer. They use their own database schema and remove it. Run one at a time: they share the realm's mail setting. Reports are in `artifacts/`, with a picture of the page if a journey failed.

`JOURNEY_LOAD_GROUPS=1,10,25,50` chooses the groups. With 10 people, 95% of each step must finish within 3 seconds (`JOURNEY_LOAD_BUDGET_MS`). The figures describe the computer they ran on, so compare runs, never two computers.

## The staging walk

**Workflow:** `Signed-in staging walk`, started by hand on `main`. It takes about 20 minutes, because it waits out a real sign-in.

It needs two ordinary accounts on staging, neither with an operator role or two-step sign-in, stored as repository secrets. The username is the account's email address. Both need the sign-in server's realm role `accesslobby-sign-in-check` ([SIC-001](../handoff/decisions/SIC-001.md)), or the walk meets an email code or the compulsory second step.

| Account | Secrets | What happens to it |
| --- | --- | --- |
| First, the same as for the [sign-in journey](public-uptime.md#sign-in-journey) | `SYNTHETIC_STAGING_USERNAME`, `SYNTHETIC_STAGING_PASSWORD` | Only looked at. No organization, no app |
| Second | `SYNTHETIC_STAGING_SECOND_USERNAME`, `SYNTHETIC_STAGING_SECOND_PASSWORD` | Keeps one organization, "AccessLobby journey test". Two-step sign-in goes on and off again |

If a run stops while two-step sign-in is on and can't take it off, the log says so. An operator then removes the authenticator app from that account before the next run.

**From your own computer.** Use this while no second account is stored: sign up a temporary one, and have it removed afterwards. The walk of 28 December 2026 was made this way and passed. Set `WALK_ORDINARY_USERNAME`, `WALK_ORDINARY_PASSWORD`, `WALK_CHANGING_USERNAME` and `WALK_CHANGING_PASSWORD`, then run the script. `WALK_RENEWAL_MINUTES=0` leaves out the long wait. `WALK_ORGANIZATION=false` makes no organization: use it for an account that is [removed](account-deletion.md) afterwards, because an organization can't be deleted.

**Load on staging.** The box "load" adds one minute in which ten people each open a page every three seconds. Tick it only in a turn agreed on [issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367), because other teams share that server. More than that needs more accounts: each one may make a limited number of [requests a minute](request-budgets.md).

There is no such walk for production. Its scheduled sign-in check is in [public uptime](public-uptime.md#sign-in-journey).

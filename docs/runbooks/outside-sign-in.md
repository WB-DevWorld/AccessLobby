# Outside sign-in service

How to install, check and remove "Sign in with AccessLobby" for outside companies' apps ([EXT-003](../handoff/decisions/EXT-003.md)). It is installed nowhere. Do not start before the gates in the [trial runbook](outside-company-trial.md) are met and the owner has said yes to the environment. Production needs its own yes.

## What it is

- One container from the release's API image, in its own Dokploy Compose service: [infra/outside-sign-in/compose.yaml](../../infra/outside-sign-in/compose.yaml). A normal release does not start, update or stop it.
- It joins the private network and the read-only database connection volume of the AccessLobby project on the same server.
- It uses at most 256 MB of memory and half a processor. Its image is already on the server.

## Before you install

1. Free disk and memory on the server, and nobody testing there. Turning the switch on restarts AccessLobby's own services.
2. An address of its own, for example `https://apps.<domain>`. **Never change it after a company uses it**: it is the name in every signed answer.
3. DNS for that address, through Cloudflare like the other addresses. Set the cache to bypass.
4. The range `10.213.47.16/28` is free (`docker network inspect` on every network). If not, set `OUTSIDE_EGRESS_SUBNET`.

## Install

1. In the AccessLobby project set `OUTSIDE_APPS_ENABLED=true` and `OUTSIDE_SIGN_IN_ORIGIN=<address>`, then deploy it. The `iam-config` log must say `Outside sign-in client: on for <address>`.
2. Create the Compose service in Dokploy with the file above and these settings:

| Setting | Value |
| --- | --- |
| `API_IMAGE` | The exact digest the API runs now |
| `ACCESSLOBBY_PROJECT` | The Compose project name of AccessLobby on this server |
| `OUTSIDE_APPS_ENABLED` | `true` |
| `OUTSIDE_SIGN_IN_ORIGIN` | The same address as in step 1 |
| `OIDC_ISSUER`, `WEB_BASE_URL` | The same values as the AccessLobby project |

3. Add the domain with HTTPS, service `outside-sign-in`, port `3002`. Deploy. Never run two copies.

## Check

- `<address>/health` answers `ok`.
- `<address>/.well-known/openid-configuration` names the exact address as `issuer`.
- `<address>/jwks` has two keys and no field `d`.
- Restart the container. The two key names stay the same.
- An operator sees **Apps of organizations** on `/admin/outside-companies`.
- Then run the trial with our own test app before any company.

## Open an app

On `/admin/outside-companies`, with two different people if possible:

1. A reviewer without a part in the company approves the app, then **accepts it as an outside app**.
2. The company sends its details and what the app asks for. A reviewer decides both.
3. An operator **opens** it. This is refused while the company check, the approved sign-in request or the website proof is missing.

To close an app, suspend it. Nobody can then use it to sign in, and its existing answers from `/me` stop.

## Keep it running

- After each AccessLobby release, set `API_IMAGE` to the API's new digest and deploy. Read the release notes first if the versions are far apart.
- Restart it at least every 90 days. Keys change at a start after 90 days.
- The keys volume holds the signing keys. Do not copy it into a backup that others can read. If it is lost, the service makes new keys, sign-ins in progress end, and apps fetch the new public keys.

## Turn off and remove

1. Set `OUTSIDE_APPS_ENABLED=false` in both services. Deploy the AccessLobby project: the log says `Outside sign-in client: off`, and the pages and routes answer 404. The outside service refuses to start.
2. Stop the outside Compose service. If AccessLobby's own project is ever taken down completely, stop this one first, because it uses that project's network.
3. Delete its keys volume only when no company will use the address again. People's permission records stay in the AccessLobby database.

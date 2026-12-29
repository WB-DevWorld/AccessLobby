# Holding page

People see this page while a release is installed ([DEL-004](../handoff/decisions/DEL-004.md)). It is a separate Dokploy Compose service from [`infra/holding-page/compose.yaml`](../../infra/holding-page/compose.yaml). It has no secret, no database and no route to AccessLobby.

## Install (once per environment)

1. In Dokploy, in the same project and on the same server as AccessLobby, create a **Docker Compose** service named `accesslobby-holding-page`. Use this repository, branch `main`, Compose Path `./infra/holding-page/compose.yaml`. Leave **Isolated Deployment** and **Autodeploy** off, and add no domain: the labels in the file name the addresses.
2. Set two environment values:
   - `HOLDING_PAGE_IMAGE`: the `iam-gateway` image digest that this environment runs now.
   - `HOLDING_PAGE_RULE` for staging: ``Host(`staging.accesslobby.com`) || Host(`stagingapi.accesslobby.com`) || Host(`stagingiam.accesslobby.com`)``. Name only addresses that the environment already serves.
3. Before deploying, check in the AccessLobby service's Preview Compose that no router sets a `priority` label.
4. Deploy. Open all three addresses: each must still show AccessLobby, not the holding page. If one shows the holding page, delete this service and stop.

Production needs the owner's yes, like every production change. It runs there since 28 December 2026, with the rule for `app`, `api` and `accounts.accesslobby.com`.

## Check

Watch the next install from a browser. The addresses must answer 503 with the page. Up to about ten seconds of 502 or 504 can come first, while the proxy still points at a container that has just stopped.

`python3 infra/scripts/holding_page_smoke.py` runs the same handover locally and in CI, with a real Traefik.

## Keep current

Autodeploy is off, so redeploy by hand after `compose.yaml` changes. The page links to the [public status page](status-page.md). Update `HOLDING_PAGE_IMAGE` when the gateway image gets a security fix. Update the rule when a public address changes.

## Remove

Delete the Dokploy service. Installs then show the bare 404 again; nothing else depends on it.

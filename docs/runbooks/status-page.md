# Public status page

A page where people and app teams see whether AccessLobby works, also while AccessLobby is down ([STS-001](../handoff/decisions/STS-001.md)). Source: [`infra/status-page/`](../../infra/status-page/compose.yaml). Installed on 26 December 2026 at [status.accesslobby.com](https://status.accesslobby.com) with the owner's yes. The website footer, the help page, the developer page and the [holding page](holding-page.md) link to it. Changing or removing it needs the owner's yes, like every change on the live monitoring server.

## Install

1. Point the chosen host name at the monitoring server with an `A` record in Cloudflare, **DNS only**, so that Traefik there can get its certificate.
2. In Dokploy, create a **Docker Compose** service named `accesslobby-status-page` on the monitoring server. Use this repository, branch `main`, Compose Path `./infra/status-page/compose.yaml`. Leave **Isolated Deployment** and **Autodeploy** off, and add no domain and no file mounts.
3. Set its environment:
   - `STATUS_HOST`: the host name of step 1.
   - `MONITORING_NETWORK`: the private network of the monitoring service, `<its App Name>_backend`.
   - `STATUS_NOTICE`: leave it empty.
4. Deploy. The monitoring service itself needs no change and no deploy. The first deploy builds one image there and needs about 200 MB of disk. That server has no swap, so read its free memory and disk first. Deploy only once the host name resolves, or the certificate request fails.

## Check

1. The page opens over https, and `http://` leads to it.
2. Every part says "Working", and "Checked at" is less than a minute old. "Not known" for one part means that the monitoring does not check that address: compare `PROBE_URLS` there with [`services.mjs`](../../infra/status-page/services.mjs). "Not known" everywhere means that the page cannot reach Prometheus: check `MONITORING_NETWORK`.
3. The monitoring's own containers were not restarted.
4. During the next staging install, the test version shows "Checking" for a short time.

## States

| On the page | `status` in `status.json` | When |
| --- | --- | --- |
| Working | `working` | The last check got an answer |
| Working, with errors | `errors` | It answers, and AccessLobby itself reports too many server errors ([ADR 036](../adr/036-error-and-sign-in-alerts.md)) |
| Checking | `checking` | Checks have failed for less than two minutes |
| Not working | `not_working` | Checks have failed for two minutes or more |
| Not known | `unknown` | No check result in the last 100 seconds |

`status.json` has `checkedAt`, `status` for the live version as a whole, and `services` with `id`, `environment` (`live` or `test`), `name`, `status` and `since`. Any website may read it. App teams may depend on these names, so add to them but do not rename them. An app should read it at most once a minute, and must never use it to decide whether someone may enter.

Interruptions come from the monitoring's own record, which goes back 30 days; the page shows 7. A single failed check is not listed. If the checks themselves were missing for more than ten minutes, the page says so.

## Write a notice

For planned work, or to say what is being done about a problem, set `STATUS_NOTICE` to one plain sentence of up to 500 characters that starts with its date and time in UTC, then deploy the service. Empty it and deploy again when it no longer holds. Name no server, person or cause that is not public.

## Update and remove

Autodeploy is off, so deploy by hand after a change in `infra/status-page/` or `design/tokens.json`, and when Node.js gets a security fix. If the monitoring service is ever created again, its network has a new name: update `MONITORING_NETWORK`. While the page runs, Docker cannot remove that network, so stop the page before stopping or deleting the monitoring service; a normal deploy of the monitoring does not need that.

To remove the page, delete the Dokploy service and the DNS record. The monitoring keeps working.

## Try a change without a server

`node --test infra/status-page/status-page.test.mjs` runs the tests. To see it with a real Prometheus, download the version that the monitoring uses, turn made-up samples of `probe_success` into data with `promtool tsdb create-blocks-from openmetrics`, start Prometheus on that folder, and run the page:

```sh
cp design/tokens.json infra/status-page/tokens.json   # the image does this; delete it afterwards
PROMETHEUS_URL=http://127.0.0.1:9090 node infra/status-page/server.mjs
```

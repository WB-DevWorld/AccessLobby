# Three-server production

**Prepared 23 December 2026. Rehearsed on simulated servers only; never run on real ones.** Design: [ADR 038](../adr/038-three-server-production.md). Decision: [HOST-002](../handoff/decisions/HOST-002.md). This runbook gives no permission to operate a host. Moving live traffic or data needs the owner's own yes.

Keep real addresses, server IDs and secrets in Dokploy and the password manager, never in Git, issues or pull requests. `<server 1>` and so on below mean private addresses.

| | Server 1 | Server 2 | Server 3 |
| --- | --- | --- | --- |
| `compose.production-app.yaml` | yes | yes | |
| `compose.production-database.yaml` | | `standby` | `primary` |
| Memory limits in total | about 3.8 GiB | about 5 GiB | about 1.3 GiB |

## 1. Servers

1. The three servers are in one region, on one private network, and on different physical machines. In OVH that needs an **anti-affinity** server group chosen when each server is created. It cannot be added later. Check that the three `hostId` values differ.
2. The provider's firewall (security group) allows SSH from the Dokploy server and the owner, and everything from the private network. Nothing else. Docker opens published ports past a firewall on the server itself, so the provider's one matters.
3. The private network must not overlap `10.0.0.0/16` (Dokploy and Docker), `10.213.47.0/28` and `10.213.48.0/28` (AccessLobby's fixed ranges) or `172.16.0.0/12`.
4. Add a 2 GB swap file, Docker log rotation, automatic security updates and a monthly `docker image prune`. The disk is 50 GB.
5. Add each server to the existing Dokploy panel under Remote Servers.

## 2. Certificates and secrets

On a private computer: `infra/production/make-private-certificates.sh <new folder> <sign-in host>`. Keep `ca.key` in the password manager and nowhere else.

In Dokploy, add file mounts to each service, all under `private-tls/`:

| Service | Files |
| --- | --- |
| Application (servers 1 and 2) | everything in `application/` |
| Databases (servers 2 and 3) | everything in `database/` |

The application services also need the realm file from the [go-live runbook](go-live-accesslobby-com.md) (section 5, step 4) at `keycloak-import/`.

Environment values are those of the go-live runbook, section 3, plus:

| Name | Where | Value |
| --- | --- | --- |
| `NODE_PRIVATE_IP` | all four services | that server's own private address |
| `DATABASE_PRIVATE_IP` | both application services | `<server 3>` |
| `IAM_PUBLIC_HOST` | both application services | host name in `IAM_PUBLIC_ORIGIN` |
| `API_DATABASE_PASSWORD` | both application services | `openssl rand -hex 32` |
| `ACTIVATION_WORKER_SECRET` | both application services | `openssl rand -hex 32` |
| `REPLICATION_PASSWORD` | both database services | `openssl rand -hex 32` |
| `DATABASE_ROLE` | database services | `primary` on server 3, `standby` on server 2 |
| `PRIMARY_PRIVATE_IP` | database service on server 2 | `<server 3>` |

**Every secret must be the same on both application servers**, `SESSION_SECRET` above all. The two database services share `IAM_DB_PASSWORD`, `IDENTITY_DB_PASSWORD` and `REPLICATION_PASSWORD` with each other, and the first two with the application servers.

## 3. First install, beside live production

1. Databases on server 3. Wait until both are healthy.
2. Databases on server 2. The first start copies everything. Then, on server 3, both of these must answer `streaming`: `SELECT state FROM pg_stat_replication` in `iam-db` and in `identity-db`.
3. The application on server 1. Wait until `node-health` is running.
4. The application on server 2. Then Keycloak's `vendor_cluster_size` on its private metrics port must be 2 on both.
5. Domains in Dokploy on both application services, as in the go-live runbook. Let's Encrypt's check would reach the wrong server about half the time, so both use the same Cloudflare Origin certificate, with Cloudflare set to Full (strict).

## 4. Load balancer

| Setting | Value |
| --- | --- |
| Listener | TCP 443, allowed only from [Cloudflare's addresses](https://www.cloudflare.com/ips/) |
| Pool | PROXY protocol version 2, to port 443 on servers 1 and 2 |
| Health check | HTTP `GET /health` on port **8081**, expects 200, every 5 seconds, out after 2 failures |

Traefik on both servers must accept the PROXY protocol from the load balancer's private addresses only. Otherwise every visitor seems to come from the load balancer.

**Not proven yet:** that OVH's load balancer accepts a separate health check port, allowed addresses and PROXY protocol together, and that it works with servers that also have their own public address. Test this with a test host name before the switch. Once a gateway joins the private network, the servers must keep their own public default route.

## 5. Every later install

One application server at a time. Never both.

1. Check that the other server is healthy and that Dokploy shows no [leftover containers](staging-auto-promotion.md).
2. Stop the `node-health` container on this server. Wait 20 seconds: visitors now use the other one.
3. Install. `node-health` starts by itself, last, once everything else is healthy.
4. Check one sign-in, then do the same on the other server.

The database changes in a release run at the first server's install, while the other still runs the old release. If a release removes or renames something the old one uses, both servers must stop for it: say so in the release note. The same goes for a Keycloak update beyond a patch release.

## 6. When a server is lost

**Server 1 or 2:** nothing to do at once. Repair or replace it, then install the same release. If server 2 is lost there is no live copy until it returns, so check the latest backup.

**Server 3:** sign-in stops until this is done.

1. Make sure server 3 is really off. In the provider's console, stop it if in doubt. Two main databases at once would each take part of the changes.
2. On server 2, run `sh infra/production/promote-standby.sh` from the database service's `code` folder. It refuses while the main databases still answer.
3. In Dokploy, set `DATABASE_PRIVATE_IP` to `<server 2>` on **both** application services and deploy both.
4. Check one sign-in. Point the scheduled backups at server 2.

**Bringing server 3 back:** it must return as the copy, never as it was. Delete its two database volumes, set `DATABASE_ROLE=standby` and `PRIMARY_PRIVATE_IP=<server 2>`, and deploy. Moving the main databases back to server 3 is the same promotion in the other direction, at a quiet time: stop the application on both servers first, so that nothing is lost.

## 7. Backups

Unchanged: both databases every 6 hours to another region, taken from the server with the main databases. The live copy is not a backup, because it copies mistakes too. Do one restore test before the switch.

## 8. The switch (needs the owner's yes)

1. Rehearse this whole section with a copy of the data and note the time it takes.
2. Announce a short stop. Stop the application on the old server.
3. Dump both databases there, restore them on server 3, and compare the number of people, apps and sign-in clients.
4. Install the same release on servers 1 and 2. Check `node-health`, and one sign-in by a test host name.
5. Point Cloudflare's three names at the load balancer. Check one sign-in through each connected app.
6. Keep the old server stopped but whole. **Way back:** point Cloudflare at it again and start it. Anything changed since step 2 would be lost, so decide within the first hour.

## Rehearsal

`infra/scripts/three_server_rehearsal.py` builds three simulated servers on one computer from the real Compose files and loses each in turn. Run `up`, `test`, then `down`.

# Three-server production

**Installed with test data on the three real servers since 23 December 2026, without visitors. What only the simulated servers have proven is said where it matters.** Design: [ADR 038](../adr/038-three-server-production.md). Decision: [HOST-002](../handoff/decisions/HOST-002.md). This runbook gives no permission to operate a host. Moving live traffic or data needs the owner's own yes.

Keep real addresses, server IDs and secrets in Dokploy and the password manager, never in Git, issues or pull requests. `<server 1>` and so on below mean private addresses.

| | Server 1 | Server 2 | Server 3 |
| --- | --- | --- | --- |
| `compose.production-app.yaml` | yes | yes | |
| `compose.production-database.yaml` | | live copy | main databases |
| `compose.production-voter.yaml` | yes | yes | yes |
| Memory limits in total | about 4 GiB | about 5.5 GiB | about 1.8 GiB |

The main databases can also be on server 2, with the live copy on server 3. The voters decide, not a setting.

## 1. Servers

1. The three servers are in one region, on one private network, and on different physical machines. In OVH that needs an **anti-affinity** server group chosen when each server is created. It cannot be added later. Check that the three `hostId` values differ.
2. The provider's firewall (security group) allows SSH from the Dokploy server and the owner, and everything from the private network. Nothing else. Docker opens published ports past a firewall on the server itself, so the provider's one matters.
3. The private network must not overlap `10.0.0.0/16` (Dokploy and Docker), `10.213.47.0/28`, `10.213.47.16/28` and `10.213.48.0/28` (AccessLobby's fixed ranges) or `172.16.0.0/12`.
4. Add a 2 GB swap file, Docker log rotation, automatic security updates and a monthly `docker image prune`. The disk is 50 GB.
5. Add each server to the existing Dokploy panel under Remote Servers.

## 2. Certificates and secrets

On a private computer: `infra/production/make-private-certificates.sh <new folder> <sign-in host>`. Keep `ca.key` in the password manager and nowhere else.

In Dokploy, add file mounts to each service, all under `private-tls/`:

| Service | Files |
| --- | --- |
| Application (servers 1 and 2) | everything in `application/` |
| Databases (servers 2 and 3) | everything in `database/` |
| Voter (all three servers) | everything in `voter/` |

The application services also need the realm file from the [go-live runbook](go-live-accesslobby-com.md) (section 5, step 4) at `keycloak-import/`.

Environment values are those of the go-live runbook, section 3, plus:

| Name | Where | Value |
| --- | --- | --- |
| `NODE_PRIVATE_IP` | all seven services | that server's own private address |
| `NODE_NAME` | voter and database services | `server-1`, `server-2` or `server-3` |
| `SERVER_1_PRIVATE_IP`, `SERVER_2_PRIVATE_IP`, `SERVER_3_PRIVATE_IP` | all seven services | `<server 1>`, `<server 2>`, `<server 3>` |
| `DATABASE_IMAGE` | both database services | the digest in the summary of the `Production database image` run |
| `IAM_PUBLIC_HOST` | both application services | host name in `IAM_PUBLIC_ORIGIN` |
| `API_DATABASE_PASSWORD` | both application services | `openssl rand -hex 32` |
| `ACTIVATION_WORKER_SECRET` | both application services | `openssl rand -hex 32` |
| `REPLICATION_PASSWORD` | both database services | `openssl rand -hex 32` |

**Every secret must be the same on both application servers**, `SESSION_SECRET` above all. The two database services share `IAM_DB_PASSWORD`, `IDENTITY_DB_PASSWORD` and `REPLICATION_PASSWORD` with each other, and the first two with the application servers.

**With the script.** `infra/operations/setup_three_servers.py` makes all seven services in Dokploy with these values, files and domains, and makes every secret itself. The secrets live only in Dokploy: copy them to the password manager afterwards. It never overwrites anything that exists, and it deploys nothing until asked. It needs a `settings.json` outside Git:

```json
{
  "dokploy": "https://<panel>", "project": "AccessLobby production (three servers)",
  "source": "<full commit of the release>", "ref": "<tag or branch at that commit>",
  "servers": {"1": {"dokploy": "<name in Dokploy>", "private": "<server 1>"}, "2": {}, "3": {}},
  "hosts": {"web": "app.example.com", "accounts": "accounts.example.com", "api": "api.example.com"},
  "images": {"IAM_IMAGE": "ghcr.io/...@sha256:...", "IAM_GATEWAY_IMAGE": "", "API_IMAGE": "", "WEB_IMAGE": "", "DATABASE_IMAGE": ""}
}
```

Fill in every value the same way as the first of its kind. Then run these. The script asks for a Dokploy API key without showing it; delete the key in Dokploy when the install is done.

1. `setup_three_servers.py settings.json --certificates <folder> --apply`
2. `setup_three_servers.py settings.json` lists anything that differs from the plan.
3. `setup_three_servers.py settings.json --deploy all` for the first install, in the order of section 3. It stops at the first failure. Later installs name one service.
4. For a later release, change `source`, `ref` and `images` in the settings and run `setup_three_servers.py settings.json --release`. It changes nothing else and deploys nothing.

Each server also needs a sign-in to the image registry in Dokploy, because the images are private. Google's registries (`gcr.io`, `registry.k8s.io`) refuse these servers, so every public image must come from somewhere else.

## 3. First install, beside live production

1. The voter on all three servers. Each waits until a second one is there, so do not wait for the first to become healthy.
2. Databases on server 3, and once both are healthy, on server 2. The first start there copies everything. Then `patronictl list` (below) must show `Leader` on server 3 and `Sync Standby`, `streaming`, on server 2 for both databases.
3. The application on server 1. Wait until `node-health` is running.
4. The application on server 2. Then Keycloak's `vendor_cluster_size` on its private metrics port must be 2 on both.
5. Domains in Dokploy on both application services, as in the go-live runbook. Let's Encrypt's check would reach the wrong server about half the time, so both use the same Cloudflare Origin certificate, with Cloudflare set to Full (strict).

## 4. Load balancer

| Setting | Value |
| --- | --- |
| Listener | TCP 443, allowed only from [Cloudflare's addresses](https://www.cloudflare.com/ips/) |
| Pool | PROXY protocol version 2, to port 443 on servers 1 and 2 |
| Health check | HTTP `GET /health` on port **8081**, expects 200, every 5 seconds, timeout 4 seconds, out after 2 failures. It allows a minute without the databases, so a takeover does not take both servers out |

Order it with its address on the private network and the two servers as members by their **private** addresses. The security group then needs no new rule: it already allows everything from that network, and 443 stays closed on the servers' public addresses.

**Traefik, on servers 1 and 2.** In Dokploy, open the server's Traefik file system, `traefik.yml`, and add the private network to the `websecure` entry point. Then restart Traefik there. The load balancer may change its own address when OVH replaces a part of it, so name the whole private network.

```yaml
entryPoints:
  websecure:
    address: ":443"
    proxyProtocol:
      trustedIPs: ["<private network, such as 10.0.0.0/24>"]
```

Without it Traefik cannot read what the load balancer sends, and every request fails. Dokploy may write this file again when Traefik is set up anew, so check it after each Dokploy update.

**Certificate, on servers 1 and 2.**

1. In Cloudflare, under **SSL/TLS > Origin Server**, create a certificate for the three host names. The owner copies the certificate and its key once, straight into the next step and the password manager.
2. In Dokploy, under **Certificates**, add it twice: once for each application server. The domains need no change: they name no certificate, and Traefik picks the one that fits the host name.
3. Set Cloudflare to **Full (strict)**.

**Rehearsed on 24 December 2026** with HAProxy as the load balancer and Dokploy's own Traefik version (3.8.0): HTTPS passed on untouched, PROXY protocol version 2, the health check on port 8081, and one throwaway certificate on both servers. Traefik saw the visitor's address, not the load balancer's.

**Not proven yet:** that OVH's load balancer accepts a separate health check port, allowed addresses and PROXY protocol together, and that it works with servers that also have their own public address. Test this with a test host name before the switch. Once a gateway joins the private network, the servers must keep their own public default route.

## 5. Every later install

One application server at a time. Never both.

**Databases and voters** change rarely, and never in the same step as the application. One server at a time: first the one with the live copy, then `patronictl list` until it is `Sync Standby` again, then the other. Deploying the main one moves the main databases to the other server, with a pause of a few seconds.

1. Check that the other server is healthy and that Dokploy shows no [leftover containers](staging-auto-promotion.md).
2. Stop the `node-health` container on this server. Wait 20 seconds: visitors now use the other one.
3. Install. `node-health` starts by itself, last, once everything else is healthy.
4. Check one sign-in, then do the same on the other server.

**Deploying the same release again changes less than it seems.** Dokploy replaces the files on the server, but Docker keeps a container whose settings did not change. That container goes on with what it read at its start, and no longer sees its mounted folder: `patronictl` then fails inside the database containers. The service itself keeps working. The next release that changes the container's image or settings puts it right.

The database changes in a release run at the first server's install, while the other still runs the old release. If a release removes or renames something the old one uses, both servers must stop for it: say so in the release note. The same goes for a Keycloak update beyond a patch release.

## 6. When a server is lost

Nothing has to be done at once.

| Lost | What happens by itself | Meanwhile |
| --- | --- | --- |
| Server 1 | Visitors use server 2 | One voter fewer: a second loss would not be covered |
| Server 2 | Visitors use server 1. Saving pauses for a few seconds | No live copy: check the latest backup |
| The server with the main databases | The live copy takes over in 20 to 30 seconds | No live copy: check the latest backup |

People who are signing in just then see an error, and can go on 20 to 30 seconds later. A form that was already open says that the step expired and works again.

What a lost application server was in the middle of saving is undone after about half a minute. Until then the rows concerned stay locked, and other changes to them wait. Without the `tcp_` settings in `patroni.yml` that would be about two hours. Rehearsed on 28 December 2026 by taking away a simulated server's network.

A server that only restarts is back before the takeover, in 15 to 20 seconds, and keeps its role.

A server that comes back joins again by itself, and its databases catch up. If it stays away, repair it soon: nothing takes over from a database that has no complete copy.

**See the state.** On server 2 or 3, in the `iam-db` container and again in `identity-db`:

`docker exec -u postgres <container> patronictl -c /opt/accesslobby/patroni.yml list`

**A server is rebuilt with empty disks.** On another server run `sh infra/production/replace-voter.sh server-N` from the voter service's `code` folder. Deploy the rebuilt server's voter with `VOTER_STATE=existing`, then its databases, which copy everything again. Remove `VOTER_STATE` afterwards.

**Move the main databases back** (optional, a pause of a few seconds each): the same `patronictl` command with `switchover` in place of `list`.

**Two servers are lost, and only server 2 or 3 is left.** There is no majority, so its databases take no changes. Bring one of the others back if at all possible: that is enough. Taking over by hand from here can lose changes and needs the owner's yes.

**Seen on the real servers on 24 December 2026**, release `c574630`, test data, polled twice a second:

| | Server 3 restarts at once | Server 3 cut off for 60 s | Planned move |
| --- | --- | --- | --- |
| Health address on servers 1 and 2 | always 200 | always 200 | always 200 |
| Website, sign-in page | always 200 | always 200 | always 200 |
| Anything that needs the database | fails for up to 18.8 s | fails for up to 22.4 s | fails for up to 2.5 s |
| Saved changes lost | 0 of 392 | 0 of 790 | 0 of 766 |
| Takeover | not needed | after 21 to 22 s | planned |

## 7. Backups

Both databases every hour to another region, taken on server 2 whether its databases are the main ones or the live copy. The live copy is not a backup, because it copies mistakes too.

**Set up**, in Dokploy on the service `database-2`, under **Backups**. Add two:

| | Service | Database | User |
| --- | --- | --- | --- |
| Sign-in | `iam-db` | `keycloak` | `keycloak` |
| AccessLobby | `identity-db` | `accesslobby` | `accesslobby` |

For both: type PostgreSQL, the destination in another region with **encryption on**, a prefix of their own, every hour (`15 * * * *` for sign-in, `20 * * * *` for AccessLobby), keep 168, which is 7 days (owner, 28 December 2026). Add one a day under a prefix of its own, keep 35. Run each once by hand and check that the file is not empty. Keep the destination's encryption key in the password manager: without it no backup can be read.

Dokploy runs `pg_dump` inside the container at `localhost`, without a password. `patroni.yml` allows that since 24 December 2026; an older database service answers "no password supplied". Deploy both database services once before setting this up (section 5).

**Restore both databases.** They belong together, so always use two backups of the same time. First take the [record of what people stopped](recovery.md#after-a-restore-repeat-what-people-stopped) from the damaged database, and apply it before visitors return: its steps 1 to 4 go around the ones below.

1. Stop the application on **both** servers: every container except `database-route` and `sign-in-route`.
2. Find the main copy: `patronictl list`, section 6. A restore works only there. The live copy follows by itself.
3. On that server, make an empty database beside each one. The digits are the time of the backup, such as `accesslobby_at_20261224180000`: `docker exec <container> psql -h /var/run/postgresql -U <user> -d postgres -c 'CREATE DATABASE "<name>_at_<digits>" TEMPLATE template0'`.
4. In Dokploy, on the database service of that server, choose **Restore backup** for each database and give the **new** name as the database name. Never the name in use: that can [bring nothing back, or empty it](recovery.md#never-restore-over-the-database-in-use). Read the log to its end. After any error, delete the new database and take another backup.
5. Compare: `docker exec <container> archive compare <new name>` lists every table with another number of rows, then and now. A table that only one of them has shows `none`. Many of those mean the wrong file; a few can come from a newer release. Look for one person you know. Then swap the names: `docker exec <container> archive use <new name>`. The former database is kept as `<name>_before_<time>`; `use` with that name undoes the swap.
6. Deploy the application on server 1, wait until `node-health` runs, then server 2. **Do not skip this:** a backup holds no permissions, and the release's migration job gives them back.
7. Check one sign-in. Once all is well, `drop` the databases that are not in use.

**If all three servers are lost**, do the first install (section 3) with the secrets from the password manager. Then restore as above.

**Rehearsed on 25 December 2026** on simulated servers with PostgreSQL 17, the exact restore command of Dokploy 0.31.13 and test data:

- Both databases were damaged, restored beside the ones in use and swapped, and the application was deployed again. A person signed in, 2 minutes 22 seconds after the start. The live copy followed.
- A backup from a release with 64 migrations, after migration 083 was installed and the person suspended. Restored over the database in use: 37 errors, and the person stayed suspended. Restored beside it: complete, the person active, and the newer migrations ran on it.
- A cut file failed with an error. The wrong file did **not**: only `compare` showed it. The database in use stayed untouched, and the swap could be undone.

On the real servers, Dokploy's backup command works on all four databases, and a dump of each was restored into a trial database without a difference. **Not proven yet:** Dokploy's restore screen itself, the transfer to and from the storage, a full restore on the real servers, and the time with real data.

## Go back to a chosen minute

Between two backups everything since the first one can be lost. With this, both databases can be put back as they were at any second of the last 7 days ([HOST-004](../handoff/decisions/HOST-004.md)). It also works on [one server](#on-one-server). **Built and rehearsed on simulated servers, not switched on anywhere.**

**Switch it on.** The owner makes a private bucket at Backblaze B2 ([HOST-005](../handoff/decisions/HOST-005.md)): no Object Lock, old versions kept 8 days, and a key that can list, read, write and delete in that bucket only. Save its details on the owner's computer as five lines, `bucket=`, `region=`, `endpoint=https://…`, `keyID=` and `applicationKey=`. Then `setup_three_servers.py settings.json --archive <that file>` gives both database services the values below. It makes the encryption key once and writes it beside the file. **Copy it into the password manager, then delete it:** without that key nothing can be read back. Deploy `database-3` and `database-2` one at a time (section 5).

| Name | Value |
| --- | --- |
| `ARCHIVE_S3_PREFIX` | Bucket and folder, such as `<bucket>/accesslobby` |
| `ARCHIVE_S3_ENDPOINT` | The storage's address, starting with `https://` |
| `ARCHIVE_S3_REGION` | Its region |
| `ARCHIVE_S3_KEY_ID`, `ARCHIVE_S3_SECRET` | The key for this bucket only |
| `ARCHIVE_ENCRYPTION_KEY` | 64 characters, as from `openssl rand -hex 32` |
| `ARCHIVE_SIGNAL_URL` | Optional, by hand: see the alert below |

A database with a missing value refuses to start and says which. Every command below runs in a database container, `iam-db` or `identity-db`:

`docker exec <container> archive <command>`

**Check it** after 15 minutes, then each week, with `status`, on the server that has the main databases. It must show a full copy from the last day, `waiting: 0 files` or a few, and no `HOLE` or `THE STORAGE DOES NOT ANSWER`.

**Get an alert.** Every 10 minutes each main database can tell an outside watch that all is well: a full copy from the last day, no hole, and no change that has waited longer than 15 minutes. When something is wrong, or the server is gone, the signal stops and the watch sends an email. With Healthchecks.io: make two checks with the names (slugs) `accesslobby-iam-db` and `accesslobby-identity-db`, period 10 minutes and grace 30 minutes, and set `ARCHIVE_SIGNAL_URL` to `https://hc-ping.com/<ping key>/accesslobby`. The database adds `-iam-db` or `-identity-db` itself. Anyone with the ping key can send a false "all is well", so treat it as a secret.

**Go back.** Both databases belong together, so always use the same minute for both.

1. Choose the last minute that was still good, in UTC. If the damage goes on, stop `web` and `iam-gateway` on **both** servers first.
2. On the server with the main databases, for each database: `back '2026-12-24 21:05 UTC'`. This changes nothing in use. It makes a second database, such as `accesslobby_at_20261224210500`, and lists the tables that had another number of rows then. Not the right minute? Try another one.
3. Going back also undoes later deletions and withdrawn consent. Follow steps 1 and 2 of [what people stopped](recovery.md#after-a-restore-repeat-what-people-stopped): close the door and take the record while the live database still has its name. Then stop the rest of the application on both servers: every container except `database-route` and `sign-in-route`. For each database: `use <second database>`. The live copy follows by itself. The former database is kept as `<name>_before_<time>`.
4. Deploy the application on server 1, wait until `node-health` runs, then server 2. This also gives the permissions back. Stop `web` and `iam-gateway` again as soon as each deployment ends.
5. **Before anyone returns,** apply the record: steps 4 to 9 of [what people stopped](recovery.md#after-a-restore-repeat-what-people-stopped). Then check what was damaged. No record taken? Undo with step 6, take it, and go back again.
6. To undo: stop the application again and `use` the `_before_` databases.
7. Once all is well, `drop` the databases that are not in use. They hold personal data and take space.

**If all three servers are lost,** do the first install (section 3) with the old secrets and the same six values. Each database keeps its history in a folder with its own number. Find the number of the lost one in the storage, under `iam-db/` and `identity-db/`, and give it to `back`: `docker exec -e ARCHIVE_CLUSTER=<number> <container> archive back latest`. Then go on with step 3, without a record. At most about the last 5 minutes are missing.

**If the storage is away,** saving goes on and the changes wait. After about 4 GB per database, which takes most of a day at least, those minutes are given up so that the disk does not fill. The next full copy starts a new unbroken history.

**Rehearsed on 24 December 2026** on simulated servers with small databases. Both databases went back to a chosen second before and after a takeover: no saved row was missing and none was too new. Making the second databases took about 11 seconds for both. A wrong minute, key, server or name was refused. With the storage away, no saved change was lost. After losing every server, new databases held the last stored change. With the whole application, a damaged account came back and the person signed in again. That took about 4 minutes, most of it the two deployments.

**Rehearsed on 28 December 2026** together with the record of what people stopped ([RST-002](../handoff/decisions/RST-002.md)): one suspension and one deletion request made after the chosen second were applied again, on both servers. That took 137 seconds in all.

**Release `f720d201` and earlier cannot reach Backblaze:** their database image holds no trusted certificates, so every https address is refused (found 29 December on the real servers, before the archive was switched on). Use a database image that has `/etc/ssl/certs/ca-certificates.crt`. **Not proven yet:** a copy to and from Backblaze itself, real amounts of data, the memory it needs under load, and the steps on the real servers.

### On one server

Staging and today's production use `compose.dokploy.yaml` ([HOST-005](../handoff/decisions/HOST-005.md)). Add the same values to its Environment, and `DATABASE_IMAGE` with the published digest of our database image, then deploy. Both databases restart over the same data, so expect sign-in to be away for a minute or more, about 30 seconds longer than in a normal install (staging, 29 December 2026: 62 to 66 seconds): on production this needs the owner's yes. The databases use an outgoing network of their own, `10.213.53.0/28`; set `ARCHIVE_EGRESS_SUBNET` if that range is taken. Take the image and the release from the same commit, or a later image.

Everything above works in the same way, with these differences: there is one server to stop and deploy, and no `database-route` or `sign-in-route`. While a minute is rebuilt, it takes about the size of the database twice on the server's disk: check the free space first.

To switch it off, empty `ARCHIVE_S3_PREFIX` and deploy. `DATABASE_IMAGE` can stay or go.

**Rehearsed on 28 December 2026** with the real Compose file, both databases, small test data and a stand-in for the storage (`infra/scripts/single_server_archive_rehearsal.py`, also in CI). Switched on over existing data, restarting both databases took about 3 seconds. After a new release had replaced its folder, both went back to a chosen second, and that could be undone. With the storage away, saving went on, the signal stopped, and the storage caught up. After losing both databases, new ones held the last stored change. Switched off again, both ran as before. **Not proven:** Backblaze itself, real amounts of data, and the application running at the same time.

## Monitoring

Each server needs its own collector of the owner's [monitoring stack](https://github.com/WB-DevWorld/Monitoring-Stack) ([ALR-002](../handoff/decisions/ALR-002.md)) before live traffic moves. It reads the server's memory, disk and containers, only sends, and publishes nothing. It is limited to 184 MB.

1. Add this to `settings.json`: `"monitoring": {"ref": "main", "write_url": "https://<Grafana host>/api/v1/write"}`.
2. Run `setup_three_servers.py settings.json --monitoring`. The owner enters the Dokploy API key and the monitoring stack's `REMOTE_WRITE_PASSWORD`. Neither is shown. It makes and starts `collector-1`, `collector-2` and `collector-3`.
3. Within a minute the dashboard *Host and containers* shows `accesslobby-production-1`, `-2` and `-3`.

At the switch, the public addresses in `PROBE_URLS` and `ALARM_URLS` stay the same, because the host names do. The first server's old collector goes when that server does.

**Not covered yet:** an alert when a database has no live copy, or when a backup is missing. Until then, look at `patronictl list` and Dokploy's backup list each week.

## 8. The switch (needs the owner's yes)

**Rehearsed on 28 December 2026** on simulated servers, from the release production ran then to this one, with made-up accounts. Sign-in was away 54 seconds, and 56 seconds with 20,000 accounts. Going back took 34 seconds. The real switch takes longer: the files travel between servers, a person checks before the names move, and Cloudflare needs its own time. Announce more than the rehearsal took.

**Before the day**

1. Check the four things that must be there first: the load balancer with a test host name, the certificate on both servers, backups with one restore done, and all three collectors.
2. Copy these settings from the old server to `application-1` and `application-2` in Dokploy. The owner does this; nobody sends the values in a message.
   - `IAM_ADMIN_USERNAME` and `IAM_ADMIN_PASSWORD`. The moved sign-in database holds the old administrator. With the new servers' own password the settings job stops with "was not ready for reconciliation", and sign-in stays away.
   - `SESSION_SECRET`, so that people stay signed in.
   - `PUBLIC_REGISTRATION_ENABLED`, `IAM_VERIFY_EMAIL`, `IAM_RESET_PASSWORD_ENABLED`, `IAM_TERMS_ACCEPTANCE_REQUIRED` and `OPERATOR_MFA_REQUIRED`. The setup script switches the first four off and the last one on, for a test install.

   After this `setup_three_servers.py settings.json` lists these names as different from the plan, and its `--deploy` refuses. Deploy the two application services in Dokploy itself. The mail settings need nothing: they come along in the database.
3. Leave `application-1` and `application-2` stopped, with their images already on the servers. Any test accounts on the new servers disappear at the switch.

**The switch**

1. Announce a short stop. Stop the application on the old server, but not its databases.
2. Dump both databases there. On the main database server, restore each beside the empty one, compare it with the old server and swap the names: steps 3 to 5 of [section 7](#7-backups). The second database server follows by itself.
3. Deploy `application-1`. It brings the databases up to the new release. Compare the number of people, apps and sign-in clients with the old server.
4. Check `node-health`, and one sign-in by a test host name. Then point Cloudflare's three names at the load balancer.
5. Deploy `application-2`. Nothing is away meanwhile.
6. Check one sign-in through each connected app.

Keep the old server stopped but whole. **Way back:** stop both new application services, start the old application, and point Cloudflare at it again. People who were signed in before the switch still are. Anything changed since the stop is lost, so decide within the first hour.

**Not proven yet:** copying the files between real servers, Cloudflare's change, OVH's load balancer, and real amounts of data. A renewal, on the old server, of a session that was made or renewed on the new ones was not tried: expect those people to sign in again.

## Rehearsal

`infra/scripts/three_server_rehearsal.py` builds three simulated servers on one computer from the real Compose files and loses each in turn. Run `up`, `test`, then `down`. `up databases` and `test databases` leave the applications out; the `Production database image` workflow runs those on every change to the databases.

On 24 December 2026 all 23 checks passed with the change archive on, and so did all 19 of the databases-only version. Two more restore checks were added on 25 December and passed. No saved change was lost in any of them. It does not cover OVH's load balancer, Cloudflare, Dokploy itself, load, or a server that stays away for hours.

## Request limits on two copies

Each API copy and each sign-in gateway counts by itself. `API_COPIES` (2 in `compose.production-app.yaml`) divides every limit between the two servers, so both together allow what one server allowed. That covers the API's [request limits](request-budgets.md) and the gateway's [limits on sign-in, password reset and sign-up](sign-in-limits.md). The cost: a visitor whose requests all reach one server meets the limit at half the number. Set it to 1 and deploy when a single server serves everyone for longer than a repair, and back to 2 before the other server returns.

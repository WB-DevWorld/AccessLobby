# ADR 038 — Production on three servers

Status: **Built, rehearsed and installed with test data — 23 December 2026. It has no visitors.** Decision: [HOST-002](../handoff/decisions/HOST-002.md). Steps: [three-server production](../runbooks/three-server-production.md).

## In plain English

- Two servers both serve visitors. Each runs the website, the API, sign-in (Keycloak), the gateway and the workers. If one stops, the load balancer sends everyone to the other, and people stay signed in.
- A third server holds the main databases. The second server keeps a live copy of them.
- If the third server is lost, the live copy becomes the main one by itself, and both application servers follow it. When the lost server returns, it catches up and becomes the live copy by itself.
- An install goes to one application server at a time, so visitors should not notice it.

## Decision

1. **Three files, seven services.** `compose.production-app.yaml` runs on servers 1 and 2, `compose.production-database.yaml` on servers 2 and 3, and `compose.production-voter.yaml` on all three. `compose.dokploy.yaml` stays the single-server file. A test keeps the services they share equal.
2. **One Keycloak cluster.** The two find each other through their shared database (Keycloak's default, `jdbc-ping`) and talk on ports 7800 and 57800 over the private network, encrypted with keys they make themselves.
3. **Every change is on both copies before it counts.** PostgreSQL waits for the live copy on each write, so a takeover loses nothing that anyone was told is saved. When the copy is away, the main database notices within seconds and works alone, and then nothing takes over from it by itself.
4. **The takeover is automatic** ([HOST-003](../handoff/decisions/HOST-003.md)). Patroni runs beside each database copy, and one voter (etcd) runs on each server. The main database must renew its claim with two of the three voters every few seconds. If it cannot for 20 seconds, it stops taking changes and the complete copy takes over. A server that is cut off can reach at most one voter, its own, so there are never two main databases.
5. **Private connections are encrypted and checked.** The databases refuse unencrypted connections, and the application checks their certificate against AccessLobby's own certificate authority.
6. **`database-route` is the only way to the databases.** The API, workers and Keycloak keep their private network. Every second it asks both copies which one is the main database, and it cuts old connections as soon as that changes.
7. **`sign-in-route` keeps each server independent.** The website and API reach sign-in on their own server under its public name. Without it neither server could start while the other was down; the rehearsal found this.
8. **`node-health` decides who gets visitors.** It answers "ok" only while the website, API and sign-in on that server all work. A takeover leaves both servers without databases for up to 30 seconds, so only a minute without them counts: otherwise the load balancer would take both out at once. Stopping it takes the server out of use first, which is how an install begins.
9. **Workers run on both.** Each job is claimed in the database (`FOR UPDATE SKIP LOCKED`), so nothing has to be started by hand when a server is lost.
10. **Shared secrets are set, not made.** The API's database password and the activation worker's secret were made on each server's own volume. Two servers would each make their own and lock the other out, so both now come from the environment.

## Known limits

- **One loss at a time.** While one of the servers 2 and 3 is away, the other has the only database copy. If two servers are away, there is no majority of voters and no takeover.
- **A takeover takes 20 to 30 seconds**, and sign-in fails during it. 20 seconds is Patroni's shortest wait. A shorter one would also react to a brief hiccup.
- **Losing server 2 pauses saving for a few seconds**, until the main database stops waiting for it.
- **The main database stays where it is** after a takeover. Moving it back is optional, and a planned step.
- **Request limits count per server.** The gateway's and API's limits live in memory. Since 28 December 2026 each server allows half the rate, so both together allow what one did; only a short burst can be larger. Keycloak's own protection against password guessing is shared.
- **Alarms count per server.** `/health/alerts` describes the server that answered. A fault on one server can need more than one check to show.
- **Database changes must suit two releases.** During an install, one server runs the new release while the other still runs the old one against the changed database.
- **A minor or major Keycloak update** stops both. Patch updates can go one server at a time, after Keycloak's own `update-compatibility check`.
- **One zone.** If the data centre is lost, all three are. Backups stay in another region, and so does every change since, once its storage is set ([HOST-004](../handoff/decisions/HOST-004.md)).

## Alternatives

- **One job per server.** Refused: any one of the three stopping would stop sign-in.
- **Managed PostgreSQL.** Less to run, but another monthly cost and another company service holding identity data. Can be reconsidered: only `database-route` and the certificate would change.
- **Docker Swarm or Kubernetes.** More to learn and run than two copies of one Compose file.
- **A person promotes the copy.** Built first (HOST-002) and replaced the same day at the owner's request: it also needs someone to notice.
- **pg_auto_failover.** Its one monitor would be a single point of failure for takeovers.
- **Saving without waiting for the copy.** Slightly faster, but a takeover could lose the last moments of changes.

## Reversal

Today's single-server production keeps running until the owner approves the switch, and stays ready as the way back afterwards. The new files can be deleted without touching it.

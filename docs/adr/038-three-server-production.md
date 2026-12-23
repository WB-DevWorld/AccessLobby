# ADR 038 — Production on three servers

Status: **Built and rehearsed in source — 23 December 2026. Nothing is installed.** Decision: [HOST-002](../handoff/decisions/HOST-002.md). Steps: [three-server production](../runbooks/three-server-production.md).

## In plain English

- Two servers both serve visitors. Each runs the website, the API, sign-in (Keycloak), the gateway and the workers. If one stops, the load balancer sends everyone to the other, and people stay signed in.
- A third server holds the main databases. The second server keeps a live copy of them.
- If the third server is lost, the live copy is made the main one by a person running one script and changing one setting. That is not automatic.
- An install goes to one application server at a time, so visitors should not notice it.

## Decision

1. **Two files, four services.** `compose.production-app.yaml` runs on servers 1 and 2. `compose.production-database.yaml` runs on server 3 as `primary` and on server 2 as `standby`. `compose.dokploy.yaml` stays the single-server file. A test keeps the services they share equal.
2. **One Keycloak cluster.** The two find each other through their shared database (Keycloak's default, `jdbc-ping`) and talk on ports 7800 and 57800 over the private network, encrypted with keys they make themselves.
3. **PostgreSQL's own streaming copy.** It is asynchronous: losing server 3 can lose the last moments of changes. Waiting for the copy on every write would stop sign-in whenever server 2 is away.
4. **Promotion by a person.** Automatic promotion needs a third voter and more software (Patroni and etcd), and its main danger is two main databases at once. The script refuses while the main database still answers, and each application server is told explicitly which database to use.
5. **Private connections are encrypted and checked.** The databases refuse unencrypted connections, and the application checks their certificate against AccessLobby's own certificate authority.
6. **`database-route` is the only way to the databases.** The API, workers and Keycloak keep their private network. After a promotion only this small container changes.
7. **`sign-in-route` keeps each server independent.** The website and API reach sign-in on their own server under its public name. Without it neither server could start while the other was down; the rehearsal found this.
8. **`node-health` decides who gets visitors.** It answers "ok" only while the website, API and sign-in on that server all work. Stopping it takes the server out of use first, which is how an install begins.
9. **Workers run on both.** Each job is claimed in the database (`FOR UPDATE SKIP LOCKED`), so nothing has to be started by hand when a server is lost.
10. **Shared secrets are set, not made.** The API's database password and the activation worker's secret were made on each server's own volume. Two servers would each make their own and lock the other out, so both now come from the environment.

## Known limits

- **Request limits count per server.** The gateway's and API's limits live in memory, so a person spread over both servers can get up to twice the limit. Keycloak's own protection against password guessing is shared.
- **Alarms count per server.** `/health/alerts` describes the server that answered. A fault on one server can need more than one check to show.
- **Database changes must suit two releases.** During an install, one server runs the new release while the other still runs the old one against the changed database.
- **A minor or major Keycloak update** stops both. Patch updates can go one server at a time, after Keycloak's own `update-compatibility check`.
- **One zone.** If the data centre is lost, all three are. Backups stay in another region.

## Alternatives

- **One job per server.** Refused: any one of the three stopping would stop sign-in.
- **Managed PostgreSQL.** Less to run, but another monthly cost and another company service holding identity data. Can be reconsidered: only `DATABASE_PRIVATE_IP` and the certificate would change.
- **Docker Swarm or Kubernetes.** More to learn and run than two copies of one Compose file.
- **A database proxy that follows the main database by itself.** Hides which database is in use at the moment that matters most.

## Reversal

Today's single-server production keeps running until the owner approves the switch, and stays ready as the way back afterwards. The new files can be deleted without touching it.

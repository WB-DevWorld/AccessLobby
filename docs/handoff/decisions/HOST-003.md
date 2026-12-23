# HOST-003

**23 December 2026 UTC · Accepted, built in source, not installed · Owner (as automatic and automated as possible, databases in step before and after) with the design by the agent · The live copy takes over by itself when the main database is lost · Amends [HOST-002](HOST-002.md)**

- **Problem.** In HOST-002 a person had to promote the live copy and point both application servers at it. Sign-in would be down until someone noticed.
- **Decision.** Patroni decides which copy is the main database, with one etcd voter on each of the three servers. Every change is saved on both copies before it counts. The application servers follow the main copy through HAProxy. A server that returns becomes the live copy by itself. Design and limits: [ADR 038](../../adr/038-three-server-production.md).
- **Our own image.** `infra/production/database/Dockerfile` adds Patroni, pinned with hashes, to the PostgreSQL image already in use. The workflow `database-image.yml` publishes it only after a rehearsal loses, cuts off and freezes simulated servers.
- **Versions.** Patroni 4.1.6, because 5.0.0 is a new major version. etcd 3.6.18, the older of its two current lines.
- **Alternatives.** pg_auto_failover (one monitor, itself a single point of failure); managed PostgreSQL (monthly cost, identity data at another service); a script that promotes when it cannot reach the main database (can make two main databases when only the network fails).
- **Risks and reversal.** More software to keep updated. One loss at a time: with a database server away, nothing takes over from the other. Nothing is installed, so reverting the change is enough.

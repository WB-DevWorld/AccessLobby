# HOST-002

**23 December 2026 UTC · Accepted, built in source, not installed · Owner (three servers, all in use, one zone) with the design by the agent · Production moves to three servers after the 26 December launch · Amends [HOST-001](../DECISIONS_LOG.md#host-001)**

- **Problem.** Production runs on one server. Any fault, restart or install there stops sign-in for every app.
- **Decision.** Three OVH d2-8 servers in one region (SBG5) on one private network. Servers 1 and 2 both run the website, API, Keycloak, gateway and workers. Server 3 holds the main databases and server 2 a live copy. Design and limits: [ADR 038](../../adr/038-three-server-production.md).
- **Order of work.** Build and rehearse first, then the owner orders the servers, then tests on them beside live production. Moving live traffic or data needs the owner's separate yes, after the 26 December launch. The load balancer, gateway and floating IP are ordered only once the servers have passed.
- **Alternatives.** One server of a stronger type (still one point of failure); two servers (the databases share a server with the public website); one job per server (any one stopping stops sign-in); a stronger type for the database server (worth it before sign-up opens widely, not for the pilot).
- **Unchanged.** Dokploy stays on its existing server and installs to all three as remote servers (HOST-001). Backups stay in a region other than the servers'.
- **Risks and reversal.** Three servers in one zone can still be lost together. The d2 range has shared processor cores. Today's production stays as the way back until the owner retires it.

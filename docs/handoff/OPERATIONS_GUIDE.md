# Operations guide

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Current status](STATUS.md) · [Runbooks by job](../runbooks/README.md)

How AccessLobby is run day to day, and what to do when something breaks. The steps themselves are in the runbooks; this page says which one, when and in what order. Reading it gives nobody permission: production, secrets and deletions need the owner's yes ([GOV-001](DECISIONS_LOG.md#gov-001)).

## Every day and every week

| When | Look at | Do |
| --- | --- | --- |
| Daily | `/admin`, "Waiting for an operator" | Recovery, approvals, deletion, reports ([daily guide](../runbooks/accesslobby-operator-daily-guide.md)). Some requests close by themselves |
| Daily | Emails from GitHub and the monitoring stack | See [alerts](#when-an-alert-arrives) |
| After every merge | The staging release report | A failed install does not repair itself ([what to do](../runbooks/staging-auto-promotion.md)) |
| Weekly | Backup list, free disk space, update pull requests | [Recovery](../runbooks/recovery.md), [dependency updates](../runbooks/dependency-updates.md) |
| Before a production release | What passed on staging, a fresh backup, the way back | [Go-live runbook](../runbooks/go-live-accesslobby-com.md) |

## What is watched

| Watcher | Checks | Tells |
| --- | --- | --- |
| The owner's monitoring stack ([ALR-002](decisions/ALR-002.md)) | Public addresses every 30 seconds, alarm pages every minute | Email after 2 minutes of failure |
| GitHub, [public uptime](../runbooks/public-uptime.md) | The same addresses from outside | Email. Scheduled for every 15 minutes, but GitHub starts it late and skips many |
| GitHub, sign-in journey | A real sign-in, the account page and sign-out, on staging and production | Email |
| Every install | Health, sign-in, website, installed version | The release report |

A [public status page](../runbooks/status-page.md) built on the first of these runs at [status.accesslobby.com](https://status.accesslobby.com). Use its notice to tell people what is being done during a long outage.

**Not watched yet:** whether a backup is missing, and whether the three-server database has lost its live copy. Look at both by hand each week. An alert for each is recommended. The change archive can [send its own signal](../runbooks/three-server-production.md#go-back-to-a-chosen-minute) once it is on, and an outside watch warns when that stops.

## Logs

Services write one JSON line per event to their container log, which Dokploy shows. Useful events: `http.server_error` (API), `web.server_error` (website), `identity.unavailable`, `database.connection_failed`. Sign-in events are in Keycloak for 90 days. Operator, app and organization actions are in the database and at `/admin/audit`. Logs must never hold tokens, passwords or email addresses; if one does, treat it as an incident.

## When an alert arrives

1. **Is it real, and for whom?** Open the three public addresses, then `/health/ready` and `/health/alerts` on the API.
2. **Is an install running?** Installs interrupt sign-in for about a minute, and the [holding page](../runbooks/holding-page.md) answers meanwhile. If it stays longer than three minutes, treat it as a failed install.
3. **Which part?** Use the table.

| People see | Likely part | Start here |
| --- | --- | --- |
| "Sign-in is unavailable" | Keycloak or its database | Container state and log of `iam`, then `iam-db` |
| Website works, account pages fail | API or its database | `/health/ready`; log of `api`, then `identity-db` |
| Holding page while nothing is installing | Holding page left in front, or containers stopped | [Holding page runbook](../runbooks/holding-page.md) |
| API and website gone right after an install, databases running | The `migrate` job failed | [When the migration fails](../runbooks/staging-auto-promotion.md#when-the-migration-fails) |
| Other failure right after an install | The release | [Failed install](../runbooks/staging-auto-promotion.md), then [rollback](../runbooks/go-live-accesslobby-com.md#7-rollback) |
| One connected app fails | That app's registration, keys or session check | `/admin/applications` readiness; the app's connection page; [error catalogue](../peers/errors.md) |
| Everybody gets "too many attempts" | Limits, or someone guessing | [Sign-in limits](../runbooks/sign-in-limits.md), [request budgets](../runbooks/request-budgets.md); sign-in events in Keycloak |
| Disk full or no free network range | The server, often because of a neighbour | Free space first; [REL-004](decisions/REL-004.md) |

## Incident response

The first minutes, the notices and who tells whom are in [launch day and support](../runbooks/launch-and-support.md#when-accesslobby-does-not-work).

A working procedure put together from the runbooks and past failures. It has not been rehearsed as a whole. **RECOMMENDED:** rehearse it once with the owner.

1. **Name one person** who decides, and write down the time and what was seen.
2. **Limit the harm.** Suspend the person or app in the console, or stop the affected container. For a leaked secret: replace it first, investigate second.
3. **Keep the evidence.** Save logs and versions before restarting. Never delete a volume.
4. **Repair in the safest order:** go back to the previous images if the database still fits, otherwise fix forward, and restore a backup only as the last step, because it loses what happened since.
5. **Check with a real sign-in,** through AccessLobby and through one connected app.
6. **Tell people.** The owner decides what to tell users, app teams and, if personal data was involved, a data protection authority. The law may set a deadline, so ask the owner at once.
7. **Learn.** Add a [lesson](LESSONS_LEARNED.md), correct the runbook, and add a check that would have caught it.

For a suspected weakness, keep the details out of issues and pull requests until the fix is on production ([SECURITY.md](../../SECURITY.md)).

## Backup, restore and disaster recovery

- **What:** both databases, always as a pair from the same time, encrypted and in another region. Also keep the deployment settings and secrets in the owner's password manager. Without them a backup cannot be used.
- **How:** [recovery](../runbooks/recovery.md) for one server, [section 7](../runbooks/three-server-production.md#7-backups) for three. Between two backups: [go back to a chosen minute](../runbooks/three-server-production.md#go-back-to-a-chosen-minute), on either, switched off so far.
- **Never over the database in use:** restore [into a new one beside it](../runbooks/recovery.md#never-restore-over-the-database-in-use), check it, then swap the names.
- **Proven:** a restore of the off-site production copy in December ([PR 214](https://github.com/WB-DevWorld/AccessLobby/pull/214)); a full damage-and-restore rehearsal beside the databases in use, on simulated servers on 25 December, 2 minutes 22 seconds until both served again, with test data only. On 28 December the first hourly production backup of each database at Backblaze was restored into an empty PostgreSQL 17 and equalled the live one, table by table.
- **Not proven:** the applications running on such a restored production backup, the swap on the real servers with Dokploy's own restore, how long a restore takes with real data, and rebuilding everything from nothing on new servers.
- **UNKNOWN:** how much data loss and downtime the owner accepts. No target is recorded. **RECOMMENDED:** choose both, because they decide how often to back up.

If the whole data centre is lost: new servers, first install with the saved secrets, restore the pair, point the public names at them, then check one sign-in through each app.

## Access

- Operators sign in through AccessLobby like everyone else and hold roles with a record of who gave them. The first owner is made with a private command.
- Keycloak's own console and the servers are reachable only on private routes ([private console](../runbooks/private-iam-console.md)).
- Recovery must work when AccessLobby does not: never put the hosting account, backups or the password manager behind an AccessLobby sign-in.
- When someone stops being an operator, end their role in the console, their server and hosting access, and replace any secret they knew.

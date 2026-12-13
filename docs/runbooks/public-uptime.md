# Public uptime checks

`.github/workflows/public-uptime.yml` checks AccessLobby from outside every 15 minutes, from GitHub's runners. It runs `infra/scripts/staging_preflight.py` against the web home page, the API's health route and the Keycloak discovery and keys. It sends GET requests only, so it never posts a form or uses up a rate limit. It doesn't expect a particular release, so deploys don't make it fail.

## What a failure means

A run fails only if the checks fail twice, 60 seconds apart. The run's summary names the target (`staging` or `production`), and the `uptime-<target>` artifact holds the JSON report for each attempt, showing which check failed and the HTTP status.

GitHub emails a failed scheduled run to the person who last changed the workflow's schedule. To send the alerts somewhere else, that person changes it, or the owner adds a notification rule in their GitHub settings. GitHub turns off scheduled workflows after 60 days without repository activity. A pushed commit turns them back on.

## Turning on production

After the first production deploy passes its smoke test, set the repository variable `ACCESSLOBBY_PRODUCTION_UPTIME` to `true` (Settings → Secrets and variables → Actions → Variables). Until then the production job does nothing and passes.

## What it doesn't cover

- Disk, memory, database and backup health on the hosts. Those need `infra/operations/monitor.py` installed on the host ([production-operations.md](production-operations.md)).
- Sign-in, sign-up and email. Those are journey tests, run after each release.
- Alerts within a few minutes. The schedule is every 15 minutes, and GitHub can delay scheduled runs under load.

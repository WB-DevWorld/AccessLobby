# Public uptime checks

`.github/workflows/public-uptime.yml` checks AccessLobby from outside, from GitHub's runners. It is scheduled every 15 minutes. GitHub starts these scheduled runs late and drops many: 18 to 21 December 2026 had about five a day, with gaps up to nine and a half hours. It runs `infra/scripts/staging_preflight.py` against the web home page, the API's health route and the Keycloak discovery and keys. It sends GET requests only, so it never posts a form or uses up a rate limit. It doesn't expect a particular release, so deploys don't make it fail.

## The monitoring stack

The owner's Grafana and Prometheus ([Monitoring-Stack](https://github.com/WB-DevWorld/Monitoring-Stack)) run on their own server. Since 22 December 2026 they check the website, the API's `/health/ready` and the sign-in discovery page of staging and production every 30 seconds, and email when one fails for 2 minutes. The addresses are in `PROBE_URLS` in that service's Dokploy settings. Alerts go to two mailboxes of the owner; a test alert arrived on 25 December. The GitHub checks on this page stay as a second, slower pair of eyes.

On 25 to 27 December other teams' addresses and the [status page](status-page.md) were added, 15 in all. Adding one takes the owner's yes, a change of `PROBE_URLS` and one deploy of that service, which costs about a minute of figures.

They also read `/health/alerts` on the API and website every minute ([ALR-002](../handoff/decisions/ALR-002.md)), from the addresses in `ALARM_URLS`. A release without that page answers 404, which raises nothing: production is covered from its first release that has it.

## What a failure means

A run fails only if the checks fail twice, 60 seconds apart. The run's summary names the target (`staging` or `production`), and the `uptime-<target>` artifact holds the JSON report for each attempt, showing which check failed and the HTTP status.

The step "Check that plain http leads to https" asks each address over http, up to three times a minute apart. A 503 there means the [holding page](holding-page.md) is answering while AccessLobby is up: delete that Dokploy service.

GitHub emails a failed scheduled run to the person who last changed the workflow's schedule. To send the alerts somewhere else, that person changes it, or the owner adds a notification rule in their GitHub settings. GitHub turns off scheduled workflows after 60 days without repository activity. A pushed commit turns them back on.

## Turning on production

After the first production deploy passes its smoke test, set the repository variable `ACCESSLOBBY_PRODUCTION_UPTIME` to `true` (Settings → Secrets and variables → Actions → Variables). Until then the production job does nothing and passes.

The same variable turns on the production alarm state and sign-in journey below.

## Errors and failed sign-ins

Each run also reads `/health/alerts` on the website and the API ([ADR 036](../adr/036-error-and-sign-in-alerts.md)) and fails when one reports too many problems within 30 minutes. An alarm that has ended is still reported for 12 hours, so a late run doesn't miss it. The run's summary names the cause:

| Summary says | Look at |
| --- | --- |
| api: server errors | API container log, lines with `"event":"http.server_error"` (route and status) |
| web: server errors | Web container log, lines with `"event":"web.server_error"` (route and digest) |
| api: failed sign-ins | Keycloak's user events for the realm: many accounts from one address suggests guessing; one app or one error code suggests a broken setting |
| Cannot currently be watched | The API has not reached Keycloak's private metrics for 10 minutes |

One incident can raise several emails, one for each run in the 12 hours after it. Change the API's limits with `ALERT_SERVER_ERRORS` (default 5) and `ALERT_SIGN_IN_FAILURES` (default 30) in the deployment's environment.

## Sign-in journey

`.github/workflows/sign-in-journey.yml` is scheduled at 12 and 42 minutes past the hour, with the same delays. The log names the step that failed: `sign_in_page`, `sign_in`, `account_page` or `sign_out`.

Both environments have a stored test account since 28 December 2026, and the whole journey [passed on both](https://github.com/WB-DevWorld/AccessLobby/actions/runs/52329376518) that day. Without one it stops after the sign-in form and shows a warning. To replace an account, create one ordinary account per environment:

1. Sign up at the environment's website with an address the owner controls, and confirm the email.
2. Give it no organization, app or administrator role, and don't turn on two-step sign-in. Use a long random password that is used nowhere else. Do give it the sign-in server's realm role `accesslobby-sign-in-check`, so the email code on a new browser and the compulsory second step leave it alone ([SIC-001](../handoff/decisions/SIC-001.md)); without it the journey fails as soon as either is switched on.
3. Store it as repository secrets (Settings → Secrets and variables → Actions → Secrets): `SYNTHETIC_STAGING_USERNAME` and `SYNTHETIC_STAGING_PASSWORD`, or `SYNTHETIC_PRODUCTION_USERNAME` and `SYNTHETIC_PRODUCTION_PASSWORD`. Use the account's email address as the username: a plain username stops working once the account is next changed.
4. Run the workflow once by hand and check that all four steps pass.

If the account is ever suspected to be exposed, change its password and the secret. It can open nothing but its own empty account.

## What it doesn't cover

- Disk, memory, database and backup health on the hosts. Disk and memory alerts need the monitoring stack's collector on that host. The production server has had one since 24 December 2026 (Dokploy service `accesslobby-production-collector`), and the shared staging server since 27 December (`shared-staging-collector`). On both, an email also goes out when many containers stop, Docker restarts, a disk is over 80% full or disappears, and on disks over 60 GB (staging's, not production's) when less than 10 GiB is free. Database and backup checks need `infra/operations/monitor.py` ([production-operations.md](production-operations.md)).
- Sign-up and email. Those are journey tests, run after each release.
- Alerts within a few minutes. Those come from the monitoring stack above.

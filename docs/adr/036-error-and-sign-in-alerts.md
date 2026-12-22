# ADR 036: Alert on errors, failed sign-ins and a broken sign-in journey

Status: implemented in source. Date: 21 December 2026. Requested by the owner after the ownership review.

## Problem

The uptime check tells us when a public address is down. Nothing told anyone when the API or website kept
answering with errors, when sign-ins kept failing, or when a person could no longer finish signing in.
`infra/operations/monitor.py` covers part of this, but it needs its own host installation, database
readers and SMTP secret, and was never installed.

## Decision

- **Alarm state in the services.** The API counts its own 5xx answers (readiness excluded). It reads Keycloak's event metrics
  once a minute over the private network and counts failed sign-ins and failed app callbacks. The website counts
  unhandled server errors. Each covers the last 30 minutes, in memory,
  and an alarm that has ended stays visible as `recent` for 12 hours.
- **`GET /health/alerts`** on the API and the website answers `ok`, `recent`, `attention` or `unknown` for each check. It is
  public, so it carries no counts, causes, thresholds or personal data.
- **GitHub sends the alert.** The uptime workflow fails on anything but `ok`, and GitHub
  emails the failure. No new server, secret or mail route.
- **Sign-in journey.** On a schedule, `sign_in_journey.py` opens the sign-in form on staging and production. With a
  dedicated test account it also signs in, opens the account page and signs out everywhere.

Defaults: 5 server errors or 30 failed sign-ins in 30 minutes. `ALERT_SERVER_ERRORS` and `ALERT_SIGN_IN_FAILURES`
change them for the API per deployment; the website's limit is fixed at 5.

## Alternatives

- Install `monitor.py` on each host: more complete (backups, queue), but needs host access and secrets for each server.
- Give the API a reader on the Keycloak database: refused, because the two databases stay separate.
- A hosted error tracker: a new processor of personal data and a new contract, for a pilot-sized service.

## Risks and reversal

- GitHub starts these scheduled runs late and drops many: 18 to 21 December 2026 had about five a day, with gaps up to nine and a half hours.
  An alert can therefore arrive hours late. The owner's own monitoring stack fixes that ([ALR-002](../handoff/decisions/ALR-002.md)).
- Someone can raise the failed sign-in alarm by failing on purpose. That costs an email and exposes nothing.
- Counts restart with a container, so an incident just before a restart can be missed. Mixed web replicas count separately.
- Event metrics are a build option of the IAM image. With an older IAM image the API sees no failures and stays `ok`.
- Reverse by reverting the change. An older release answers 404, which the check reports without failing.

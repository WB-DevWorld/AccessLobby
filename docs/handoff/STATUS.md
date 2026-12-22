# AccessLobby status

Current state only, kept short. Read this after [AGENTS.md](../../AGENTS.md) and before any task. History lives in Git, pull requests and the [decisions log](DECISIONS_LOG.md); the old [tracker](IMPLEMENTATION_STATUS.md) and [execution ledger](../../CURRENT-WORK.md) are archives frozen on 22 December 2026.

**Last reviewed:** 22 December 2026 02:20 UTC, main `1f4241b`.

## Live versions

| Environment | Running | How it gets there | Evidence |
| --- | --- | --- | --- |
| Production (`accesslobby.com`, OVH d2-8) | `94baac1` (14 December), Keycloak 26.8.2, PostgreSQL 17.11 | Manual `Promote production` run, only after the owner says yes for that release | `/health/ready` read 21 December 19:05 UTC |
| New staging (`staging.accesslobby.com`) | `6d5046e` (Keycloak 26.8.4, PostgreSQL 17.12, operator two-step on: `OPERATOR_MFA_REQUIRED=true`), installed automatically 22 December 03:56 UTC | `Promote audited staging application` installs main's newest published commit ([STG-CD-001](DECISIONS_LOG.md#stg-cd-001)); switch `ACCESSLOBBY_STAGING_CD_ENABLED` | Promote run 50966708034 passed (reported by the staging-install thread) |
| Old staging (`realjanelove.com`) | `8401005` | Manual; being retired | Still serves Enben, the reference consumer and WordPress test sites |

Production is behind main by every change since 14 December, including Keycloak 26.8.4 (security fixes, PAR off), PostgreSQL 17.12, Next.js 16.5.3 (security fixes), passkeys and security keys, operator two-step sign-in and the activation worker. The owner asked on 22 December to be asked again once all of it has passed on staging.

## In progress

<<<<<<< HEAD
Workstreams that span several pull requests, one bullet each, with a blank line between bullets. Open pull requests are not listed: GitHub's list is the record.

- **Staging checks before the production list.** New staging runs `6d5046e` or later. Left: an operator sign-in with a second step, the activation worker's status, and the database versions read from the running services. Then one production list goes to the owner.

- **Organization-owned apps** ([D6](#owner-decisions-22-december)). Membership terms merged (PR 234); next organization owners (migration 030), then transfers (031).

- **Open experience gaps** ([XQG-002](DECISIONS_LOG.md#xqg-002)). [Experience audit](../ui/EXPERIENCE-AUDIT.md): next EA-008 on the operator console and sign-in pages, then the EA-009 speed baseline.

- **Release proof and deploy timing** ([REL-002](DECISIONS_LOG.md#rel-002)). Report merged (PR 247); next feed in the sign-in journey check from PR 242, then timed no-change and rollback runs on staging.

- **Keycloak image without NSS and SQLite** ([IAM-PATCH-002](DECISIONS_LOG.md#iam-patch-002)). Clears CVE-2026-149235, which blocked every merge. Next: new staging installs it; check one sign-in, then it joins the production list.

- **Next.js 16.5.3** ([DEP-001](DECISIONS_LOG.md#dep-001)). On main since `4006ac9`; needs a signed-in look on new staging, then the production list.

- **Automatic dependency updates** ([DEP-002](DECISIONS_LOG.md#dep-002)). [Runbook](../runbooks/dependency-updates.md). Next: watch Dependabot's first pull request through CI, then start the daily merge task.

- **Split the API's 900-line controller.** After the organization-app pull requests.
=======
| Work | Where | State |
| --- | --- | --- |
| Staging checks before the production list | New staging, `6d5046e` | Left: an operator sign-in with a second step, the activation worker's status, and the database versions read from the running services. Then one production list goes to the owner |
| Organization-owned apps ([D6](#owner-decisions-22-december)) | PR 234 (membership terms, migration 029), then organization owners (030) and transfers (031) | PR 234 open |
| Open experience gaps ([XQG-002](DECISIONS_LOG.md#xqg-002)) | [Experience audit](../ui/EXPERIENCE-AUDIT.md) | Next: EA-008 on the sign-in pages, and a signed-in load test (EA-009) |
| Error, failed-release and sign-in journey alerts | PR 242 | Open |
| Release proof report and deploy timing ([REL-002](DECISIONS_LOG.md#rel-002)) | PR 247 | Open. Next: feed in the PR 242 sign-in check, then timed no-change and rollback runs on staging |
| Keycloak image without NSS and SQLite ([IAM-PATCH-002](DECISIONS_LOG.md#iam-patch-002)) | Clears CVE-2026-149235, which blocks every merge | Next: new staging installs it; check one sign-in, then it joins the production list |
| Next.js 16.5.3 ([DEP-001](DECISIONS_LOG.md#dep-001)) | On main `4006ac9` | Needs a signed-in look on new staging, then the production list |
| Automatic dependency updates ([DEP-002](DECISIONS_LOG.md#dep-002)) | [Runbook](../runbooks/dependency-updates.md) | Next: watch Dependabot's first pull request through CI, then start the daily merge task |
| Merges wait for the previous staging install ([DEL-002](DECISIONS_LOG.md#del-002)) | `release-slot` CI job, then the queue set to merge up to three together with a 180-minute limit | Until it merges, the coordinator spaces queue merges by hand |
| Split the API's 900-line controller | After the organization-app PRs | Waiting |
>>>>>>> origin/main

## Waiting on the owner

- Production install of the release above, after staging passes ([GOV-001](DECISIONS_LOG.md#gov-001)).

- Production host for growth beyond the Matlao pilot (decision D8, options assessed 13 December). Needed before Matlao opens further.

- Legal text for the terms box, the support address at `/admin/legal`, an authenticator for the owner's operator account, and a yes to search indexing on production.

- The [second app study](../runbooks/second-app-study.md) with real people (EA-002), and a screen reader and phone pass (EA-003).

- Old staging retirement, after its remaining sites move.

- For the alerts: one ordinary test account on staging and one on production, stored as repository secrets ([steps](../runbooks/public-uptime.md#sign-in-journey)), and a choice of outside monitoring service, because GitHub runs its scheduled checks only a few times a day.

## Owner decisions 22 December

D1 [GOV-001](DECISIONS_LOG.md#gov-001) autonomy model; D2 Keycloak and PostgreSQL patches on production once staging passes; D3 operator two-step in production once each operator has an authenticator, with several kinds of second step allowed; D4 [DEL-001](DECISIONS_LOG.md#del-001) merge queue, strict ruleset and automatic staging install; D5 [MEM-002](DECISIONS_LOG.md#mem-002) this file; D6 organization-owned apps next, audit items EX07 to EX16 parked; D7 Chameleon experience audit and PR quality gate. D8 (host) is open.

## Next action

Merge open green pull requests through the merge queue; when the staging checks above pass on `6489cf6` or later, prepare the production list (release note, image digests, rollback) for the owner.

## How to keep this file

- Change it only when what it says changes: a new live version, a workstream that starts, moves on or ends, a new owner blocker, the next action. A single pull request's progress belongs in that pull request, not here.
- Edit only the row or bullet your change is about, and keep a blank line between bullets, so that pull requests touching different bullets merge without conflicts. A new bullet goes directly after the bullet it relates to, not at the end.
- Replace text; never append history. Finished work leaves the list; its evidence stays in its pull request.
- Keep it under 200 lines. Mark anything you did not observe yourself with its source and date.

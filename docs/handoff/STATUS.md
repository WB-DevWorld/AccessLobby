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

Workstreams that span several pull requests, one bullet each, with a blank line between bullets. Open pull requests are not listed: GitHub's list is the record.

- **Staging checks before the production list.** Seen on `ddae1b9`, 22 December: both databases on the PostgreSQL 17.12 image, Keycloak 26.8.4, the activation worker healthy and "On" in the console, and an operator sign-in with an authenticator app. Left: the longer time for a setup step ([MFA-002](decisions/MFA-002.md)) and the reset that returns to sign-in ([RST-001](decisions/RST-001.md)) on staging, then one password reset there. Then one production list goes to the owner.

- **Organization-owned apps** ([D6](#owner-decisions-22-december)). Membership terms (PR 234, migration 029) and organization owners ([OWN-001](decisions/OWN-001.md), 030) merged; transfers of a personal app to an organization ([OWN-002](decisions/OWN-002.md), 031) and the account removal record ([DAT-002](decisions/DAT-002.md), audit EX04, 032) in review.

- **Open experience gaps** ([XQG-002](DECISIONS_LOG.md#xqg-002)). [Experience audit](../ui/EXPERIENCE-AUDIT.md): next a readable page while a release installs (EA-018), a signed-in load test (EA-009), and a staging recheck of the signed-in pages (EA-013 to EA-017).

- **Seven product families** ([PRD-002](decisions/PRD-002.md)). Named on the home page, the signed-in home page and `/products`, each with its real state. Next: a public app directory, app descriptions and invitations by email.

- **Sign-in for outside companies** ([PRV-001](decisions/PRV-001.md)). The 12 privacy and consent rules are adopted; nothing is open. Next: build the parts PRV-001 lists.

- **Invitations by email** ([INV-001](decisions/INV-001.md)). Built with migration 035 and a private mail worker. Next: staging installs it, then the owner adds the mail account (below) and one invitation is sent to a test address.

- **Large companies: staff import** ([SCIM-001](decisions/SCIM-001.md)). Built with migration 068 and off everywhere (`STAFF_IMPORT_ENABLED`). Next: staging installs it, then one test directory connects ([runbook](../runbooks/staff-import.md)). Sign-in through a company's own system follows, for companies the owner approves.

- **Open experience gaps** ([XQG-002](DECISIONS_LOG.md#xqg-002)). [Experience audit](../ui/EXPERIENCE-AUDIT.md): next conflicting organization changes (EA-017), and a signed-in load test (EA-009).

- **Release proof and deploy timing** ([REL-002](DECISIONS_LOG.md#rel-002)). Report merged (PR 247); next feed in the sign-in journey check from PR 242, then timed no-change and rollback runs on staging.

- **Keycloak image without NSS and SQLite** ([IAM-PATCH-002](DECISIONS_LOG.md#iam-patch-002)). Clears CVE-2026-149235, which blocked every merge. Next: new staging installs it; check one sign-in, then it joins the production list.

- **Next.js 16.5.3** ([DEP-001](DECISIONS_LOG.md#dep-001)). On main since `4006ac9`; needs a signed-in look on new staging, then the production list.

- **Automatic dependency updates** ([DEP-002](DECISIONS_LOG.md#dep-002)). [Runbook](../runbooks/dependency-updates.md). The daily merge task runs from 23 December. Node 24.24.0 and nginx 1.31.11 are on staging since 22 December 11:40 UTC. Next: the first minor package, lint and WordPress updates (PR 268), then a real sign-in on staging.

- **Split the API's 900-line controller.** After the organization-app pull requests.

## Waiting on the owner

- Production install of the release above, after staging passes ([GOV-001](DECISIONS_LOG.md#gov-001)).

- Production host for growth beyond the Matlao pilot (decision D8, options assessed 13 December). Needed before Matlao opens further.

- Legal text for the terms box, the support address at `/admin/legal`, an authenticator for the owner's operator account, and a yes to search indexing on production.

- The [second app study](../runbooks/second-app-study.md) with real people (EA-002), and a screen reader and phone pass (EA-003).

- A lawyer's check of the outside-company rules ([PRV-001](decisions/PRV-001.md)) before any outside company joins.

- The mail account for invitation emails: four `MAIL_*` values in Dokploy, for staging and later production ([steps](../runbooks/go-live-accesslobby-com.md#8-mail-forward-email-then-enable-sign-up-verification-and-reset), step 6). Until then invitations are shared as links.

- Old staging retirement, after its remaining sites move.

- For the alerts ([ADR 036](../adr/036-error-and-sign-in-alerts.md); watching staging since 22 December, production from its next install): one ordinary test account on staging and one on production, stored as repository secrets ([steps](../runbooks/public-uptime.md#sign-in-journey)), and a choice of outside monitoring service, because GitHub runs its scheduled checks only a few times a day.

## Owner decisions 22 December

D1 [GOV-001](DECISIONS_LOG.md#gov-001) autonomy model; D2 Keycloak and PostgreSQL patches on production once staging passes; D3 operator two-step in production once each operator has an authenticator, with several kinds of second step allowed; D4 [DEL-001](DECISIONS_LOG.md#del-001) merge queue, strict ruleset and automatic staging install; D5 [MEM-002](DECISIONS_LOG.md#mem-002) this file; D6 organization-owned apps next; audit items EX07 to EX10 (company access with time periods) unparked by the owner at 15:12 UTC to follow them, EX11 to EX16 still parked; D7 Chameleon experience audit and PR quality gate. D8 (host) is open.

## Next action

Merge open green pull requests through the merge queue; when the staging checks above pass on `6489cf6` or later, prepare the production list (release note, image digests, rollback) for the owner.

## How to keep this file

- Change it only when what it says changes: a new live version, a workstream that starts, moves on or ends, a new owner blocker, the next action. A single pull request's progress belongs in that pull request, not here.
- Edit only the row or bullet your change is about, and keep a blank line between bullets, so that pull requests touching different bullets merge without conflicts. A new bullet goes directly after the bullet it relates to, not at the end.
- Replace text; never append history. Finished work leaves the list; its evidence stays in its pull request.
- Keep it under 200 lines. Mark anything you did not observe yourself with its source and date.

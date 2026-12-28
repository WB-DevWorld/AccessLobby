# AccessLobby status

Current state only, kept short. Read this after [AGENTS.md](../../AGENTS.md) and before any task. History lives in Git, pull requests and the [decisions log](DECISIONS_LOG.md); the old [tracker](IMPLEMENTATION_STATUS.md) and [execution ledger](../../CURRENT-WORK.md) are archives frozen on 22 December 2026.

**Last reviewed:** 24 December 2026 21:56 UTC, main `6091efd` (live versions and the launch bullet only).

**Opening of the Matlao and CETECH shops** (planned for 26, then 28 December; no date since 26 December, when it was tied to ERPNext's live system): AccessLobby's part, refreshed about every 15 minutes, is on a branch and not here, because each merge to main interrupts staging: [LAUNCH-STATUS.md](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md).

## Live versions

| Environment | Running | How it gets there | Evidence |
| --- | --- | --- | --- |
| Production (`accesslobby.com`, OVH d2-8) | `94baac1` (14 December), Keycloak 26.8.2, PostgreSQL 17.11 | Manual `Promote production` run, only after the owner says yes for that release | `/health/ready` read 21 December 19:05 UTC |
| New staging (`staging.accesslobby.com`) | Main's newest published release: `6c0c979` on 24 December 21:55 UTC (Keycloak 26.8.4, PostgreSQL 17.12, operator two-step on: `OPERATOR_MFA_REQUIRED=true`); merges install by themselves | `Promote audited staging application` installs main's newest published commit ([STG-CD-001](DECISIONS_LOG.md#stg-cd-001)); switch `ACCESSLOBBY_STAGING_CD_ENABLED` | The website's own release, read 24 December 21:55 UTC; the versions in brackets were read on 22 and 23 December. After a failed install, see [REL-004](decisions/REL-004.md) |
| Old staging (`realjanelove.com`) | `94baac18` | Manual; being retired | Still serves Enben, the reference consumer and WordPress test sites |

Production is behind main by every change since 14 December, including Keycloak 26.8.4 (security fixes, PAR off), PostgreSQL 17.12, Next.js 16.5.3 (security fixes), passkeys and security keys, operator two-step sign-in and the activation worker. The owner asked on 22 December to be asked again once all of it has passed on staging.

## In progress

Workstreams that span several pull requests, one bullet each, with a blank line between bullets. Open pull requests are not listed: GitHub's list is the record.

- **Opening of the Matlao and CETECH shops.** AccessLobby's production stays on `94baac1`. On 24 December production began to require the client secret of `matlao` (16:04 UTC), and the owner's sign-in on matlao.com passed at 16:18. The CETECH shop's sign-in has been active on production since 16:02, without a real sign-in yet; a signed-in order passed on staging on 24 December. Matlao turned on longer sign-ins at 18:56 UTC that day. Left: the first renewal on production, not seen yet, and a real sign-in to the CETECH shop once it is online. Current state: the launch file linked at the top.

- **Production on three servers** ([HOST-002](decisions/HOST-002.md), [HOST-003](decisions/HOST-003.md), [ADR 038](../adr/038-three-server-production.md)). The databases' live copy takes over by itself. Going back to a chosen minute ([HOST-004](decisions/HOST-004.md)) is built and rehearsed on simulated servers, and switched off until the owner makes its storage. Compose files, scripts and [runbook](../runbooks/three-server-production.md) in source, rehearsed on simulated servers. Since 23 December installed with test data on the three OVH servers, without visitors or a public address. There, six failure tests lost no saved change ([evidence](https://github.com/WB-DevWorld/AccessLobby/pull/331)). Rehearsed on simulated servers since: a backup and full restore, Traefik behind a load balancer, and signing in during a takeover. On 24 December the real servers got release `c574630` and a monitoring collector each. A sudden loss of server 3 then lost no saved change, and the load balancer's health address stayed available. Next, after the launch: load balancer, certificate, scheduled backups with a restore from storage, and a sign-in by a real person. Moving live traffic or data needs the owner's separate yes, after the shops' opening.

- **Staging checks before the production list.** Seen on `ddae1b9`, 22 December: both databases on the PostgreSQL 17.12 image, Keycloak 26.8.4, the activation worker healthy and "On" in the console, and an operator sign-in with an authenticator app. The longer time for a setup step ([MFA-002](decisions/MFA-002.md)) and the reset that returns to sign-in ([RST-001](decisions/RST-001.md)) are installed there. Left: one password reset there. Then one production list goes to the owner.

- **Organization-owned apps** ([D6](#owner-decisions-22-december)). Membership terms (PR 234, migration 029) and organization owners ([OWN-001](decisions/OWN-001.md), 030) merged; transfers of a personal app to an organization ([OWN-002](decisions/OWN-002.md), 031) and the account removal record ([DAT-002](decisions/DAT-002.md), audit EX04, 032) merged.

- **Changing an app in use** ([CHG-001](decisions/CHG-001.md), 085). Owners can ask for a new address or entry rule for an active app; a reviewer decides, and the old settings work until then. Next, on staging: one real move of a test app. Production needs the owner's separate yes.

- **Company access with time periods** (audit EX07-EX10, restarted by the owner 22 December 15:12 UTC). Authority events ([EVT-001](decisions/EVT-001.md), 034), customer installations ([INST-001](decisions/INST-001.md), 036), reasons ([ASSIGN-001](decisions/ASSIGN-001.md), 037), the access check for apps ([ACCESS-001](decisions/ACCESS-001.md)), requests ([AREQ-001](decisions/AREQ-001.md), 038), reviews ([AREV-001](decisions/AREV-001.md), 039), job rules ([JOB-001](decisions/JOB-001.md), 051), guests and suppliers ([GUEST-001](decisions/GUEST-001.md), 052), lending ([DLG-001](decisions/DLG-001.md), 053) and their screens are merged and on staging. Offering an app to a company from developer tools, regular reviews ([AREV-002](decisions/AREV-002.md), 075), the organization access report ([RPT-001](decisions/RPT-001.md)) and job and end-date controls on member rows merged on 25 December (PR 362). In review: rules that renew access ([RENEW-001](decisions/RENEW-001.md), 082), an organization's notices and guest status ([NOTE-001](decisions/NOTE-001.md)) and telling apps that access changed, sending switched off ([DLV-001](decisions/DLV-001.md), 083).

- **Shared commerce architecture** ([COM-001](decisions/COM-001.md)). The teams debated it on 24 December; AccessLobby's part is proposed. Built from it, in source: after a restored backup, removed staff and ended access stay removed ([RST-003](decisions/RST-003.md)). The shop platform can also request sign-in for each new shop itself, with our review of each ([PLT-001](decisions/PLT-001.md), 093, issue 397), on staging since 26 December (`fa3d4d7`); not tried yet with a real service. Next: the owner's yes, no or change, after the shops' opening.

- **Account recovery without email** ([REC-001](decisions/REC-001.md)). On staging since 23 December (`76d652f`): a saved recovery key, a 7-day wait and two operators; the console's first page shows what waits for an operator. Next: a walk through on staging with test accounts, which needs a second identity operator there and the support address below.

- **A new owner for a company whose owners are gone** ([OWN-003](decisions/OWN-003.md), migration 098), and the rule that a company of three or more has an owner and two administrators ([OWN-004](decisions/OWN-004.md)). In source. Next: a walk through on staging with test accounts, which needs a second identity operator there and the support address below. Production needs the owner's separate yes.

- **Results of identity and business checks** ([VER-001](decisions/VER-001.md), 076). AccessLobby can receive and show them; switched off, because no ZeroTrust Verify service was found to send any. Recovery without an email address or a saved key waits for the same service. On 24 December the owner chose to decide later who provides it, so both stay closed.

- **Safer operator roles** ([ROL-001](decisions/ROL-001.md), [ROL-002](decisions/ROL-002.md), [TRU-001](decisions/TRU-001.md)). End dates, a preview before every role change, and a second operator's approval for high-risk actions (off while there is only one operator), and a public page at `/trust`, seen on staging 23 December. Next: an operator looks at `/admin/approvals` and a role preview on staging.

- **Foundations for the unbuilt products.** Private app totals ([INS-001](decisions/INS-001.md)) come first, then the one organization a person lets an app see ([ORG-001](decisions/ORG-001.md)), then a register of services and AI agents ([MID-001](decisions/MID-001.md), 041) and their sign-in with their own key ([MID-002](decisions/MID-002.md), 043), with pages for owners (`/apps/manage/agents`) and operators (`/admin/agents`). Migration 074 adds using another owner's app after that owner's yes ([MID-003](decisions/MID-003.md)) and a person's limits on an AI agent acting for them ([MID-004](decisions/MID-004.md)), and 079 has the agent ask before each change ([MID-005](decisions/MID-005.md), on staging since 25 December); without a migration come a record of what a person agreed to share with today's apps ([CNS-006](decisions/CNS-006.md)) and a comparison with other apps together ([INS-002](decisions/INS-002.md)), and an app's own service can ask whether people and memberships it knows still stand ([STD-001](decisions/STD-001.md), on staging since 25 December). What a person shares with outside companies ([CNS-001](decisions/CNS-001.md), 042), the check of each outside company ([CNS-002](decisions/CNS-002.md), 048), the list of who stopped and what to delete ([CNS-003](decisions/CNS-003.md), 050) organization approval for work details ([CNS-004](decisions/CNS-004.md), 049) and the deletion list for an organization that stops ([CNS-005](decisions/CNS-005.md), 073), and the deletion list for members who leave, removal of sharing records 3 years after they end and a reminder before a yearly check ends ([CNS-007](decisions/CNS-007.md), 080, on staging since 25 December) are built and switched off. Opening them needs the lawyer's check, the trial and the owner's approval.

- **Invitations by email** ([INV-001](decisions/INV-001.md)). Merged (PR 277, migration 035, a private mail worker) and part of the releases installed on staging since 22 December. Next: the owner adds the mail account (below) and one invitation is sent to a test address. Inviter names and invitation reports: [INV-002](decisions/INV-002.md), migration 054. Organization contacts ([ORG-002](decisions/ORG-002.md), 055), a check page before membership changes ([MBR-001](decisions/MBR-001.md)) and inviting a list ([INV-003](decisions/INV-003.md)).

- **Suspending an organization** ([ORG-003](decisions/ORG-003.md), migration 097). In source. An identity operator can suspend an organization that breaks the rules and lift that again. Next: staging installs it, then an operator tries both on a test organization there.

- **Branches, departments and teams** ([UNIT-001](decisions/UNIT-001.md), migration 066, and [UNIT-002](decisions/UNIT-002.md), 067). Merged (PRs 286 and 310) and on staging since 23 December 09:50 UTC, including giving an app to everyone in one. Next: a signed-in look on staging, which needs a test organization there.

- **Large companies: staff import** ([SCIM-001](decisions/SCIM-001.md)). Built with migration 068 and off everywhere (`STAFF_IMPORT_ENABLED`). Next: staging installs it, then one test directory connects ([runbook](../runbooks/staff-import.md)).

- **Large companies: company sign-in** ([SSO-001](decisions/SSO-001.md)). Built and off everywhere (`COMPANY_SIGN_IN_PROVIDERS` is empty). Next: staging installs it switched off. Each company then needs the owner's approval ([runbook](../runbooks/company-sign-in.md)).

- **Open experience gaps** ([XQG-002](DECISIONS_LOG.md#xqg-002)). [Experience audit](../ui/EXPERIENCE-AUDIT.md): the signed-in load test passed on a local copy (EA-009). Next, on staging: the same test, which waits on the test account below, and the rest of the signed-in recheck (EA-013, EA-016, EA-026). The operator console was looked over there on 26 December and passed.

- **Seven product families** ([PRD-002](decisions/PRD-002.md)). Named on the home page, the signed-in home page and `/products`, each with its real state. The public directory at `/directory` shows only apps ([DIR-001](decisions/DIR-001.md)) and organizations ([DIR-004](decisions/DIR-004.md)) whose owner chose to be listed, with one search across both. App owners can add a category and pictures, and each app's page shows related apps ([DIR-005](decisions/DIR-005.md), 081). Owners see how often their listing was shown and opened ([INS-003](decisions/INS-003.md), 069). Long descriptions written by AI are built but switched off ([DIR-002](decisions/DIR-002.md)); operators watch, limit and switch AI at `/admin/ai` ([AIC-001](decisions/AIC-001.md)). A person's app list starts with their favourites and recently used apps ([DIR-003](decisions/DIR-003.md)). Next: a first staging run of the AI writer.

- **Fixes from the product audit of 25 December.** Names in teams ([NAM-001](decisions/NAM-001.md)), then one group of changes: finding people by email, shorter sign-up, a page for businesses, shorter pages ([UI-001](decisions/UI-001.md)), proof when someone leaves ([LEAVE-001](decisions/LEAVE-001.md)), faster search and database separation between companies ([SEC-008](decisions/SEC-008.md), extended to app access and staff import by [SEC-010](decisions/SEC-010.md), migration 095, not on staging yet). Our own pages for the privacy notice and the terms ([LEG-004](decisions/LEG-004.md)), still drafts. A period for the general history ([HIS-001](decisions/HIS-001.md), off until the owner chooses) and page speed for real visits ([SPD-001](decisions/SPD-001.md)). Test apps without a review ([TST-001](decisions/TST-001.md)), and plans and invoices, switched off ([BILL-001](decisions/BILL-001.md)). All of it on staging since 26 December 03:08 UTC ([PR 399](https://github.com/WB-DevWorld/AccessLobby/pull/399), release `e395bd1`); the public pages were looked at there without signing in. Next: a signed-in look at the new pages, which needs a test account. Before production: Matlao's repair for [REG-002](decisions/REG-002.md), then the owner's yes.

- **Switching between accounts** ([ACC-002](decisions/ACC-002.md)). On staging since 27 December 2026 (release 639ee9c6); the page and its way to sign-in were checked there signed out. The switch itself was tried only on a local copy with a connected app open. Next: a person switches between two real accounts on staging, with a connected app open.

- **Developer documentation and tools.** Public guide and API reference at `/developers` ([DEV-001](decisions/DEV-001.md)), with pages for services and AI agents, moving existing users in, and outages ([DEV-009](decisions/DEV-009.md)). Code kits for Node.js and Next.js ([DEV-005](decisions/DEV-005.md)), and for PHP, Laravel, Flask, Django and FastAPI ([DEV-008](decisions/DEV-008.md)), in `packages/`; none is on a public package registry. Other apps link to `/switch` for switching apps ([DEV-007](decisions/DEV-007.md)). App managers see their app's connection at `/apps/manage/[id]/connection` (migration 057, [DEV-002](decisions/DEV-002.md)) and set its public keys at `/apps/manage/[id]/keys` (migration 058, [DEV-003](decisions/DEV-003.md)); the activation worker copies keys to the sign-in service, so keys wait while automatic activation is off. Sign-in pages link Help to `/help/app/[clientId]`, with the support contact managers set at `/apps/manage/[id]/support` (migration 059, [DEV-004](decisions/DEV-004.md)). Managers keep the live and test versions of an app together at `/apps/manage/groups` (migration 060, [DEV-006](decisions/DEV-006.md)). Next: a full sign-in with the kit on staging, which waits on the staging test account below.

- **WordPress sites** ([WPP-001](decisions/WPP-001.md), [SES-008](decisions/SES-008.md), issue #59). Plugin 0.2.0-beta.2 with a guide and download at `/developers/wordpress`; tested on disposable WordPress and WooCommerce sites only. The owner chose the WooCommerce staging shop for the first install (26 December) and wants AccessLobby as that shop's only sign-in before it launches. Nothing is installed there yet: the time is being agreed with the other teams on issue #413. The owner decided ([WPP-002](decisions/WPP-002.md)) that the shop restarts with administrators and products only, without other users and orders, and with guest checkout on. This is rehearsed on staging first, after a tested backup and the other teams' answers; the live shop needs the owner's separate yes. Updates reach sites only after a production install.

- **Sign-in for outside companies** ([PRV-001](decisions/PRV-001.md)). The 12 privacy and consent rules are adopted. Private IDs ([PID-001](decisions/PID-001.md)) and a separate sign-in service ([EXT-001](decisions/EXT-001.md)) with its switch, keys, limits and pages ([EXT-002](decisions/EXT-002.md)) are in source, with operator approval of each app, a container and a realm client ([EXT-003](decisions/EXT-003.md)). All switched off and installed nowhere. Next: the lawyer's check, then an address, a staging install and a trial, each with the owner's yes ([runbook](../runbooks/outside-sign-in.md)).

- **Public status page** ([STS-001](decisions/STS-001.md)). Live at [status.accesslobby.com](https://status.accesslobby.com) since 26 December 2026, on the monitoring server ([runbook](../runbooks/status-page.md)). Links from the website, help and developer pages are in source. Next: one hand deploy of the holding page on staging, and the links on production with its next approved release.

- **Release proof and deploy timing** ([REL-002](DECISIONS_LOG.md#rel-002), [REL-003](decisions/REL-003.md)). Every staging install is reported and timed. The 33 installs from 23 December 01:34 UTC to 24 December 00:51 UTC took sign-in down for at most 71 to 84 seconds each (budget 90). Next: a full sign-in, which waits on the staging test account below.

- **Keycloak image without NSS and SQLite** ([IAM-PATCH-002](DECISIONS_LOG.md#iam-patch-002)). Clears CVE-2026-149235, which blocked every merge. On staging, where a password sign-in worked on 22 December (`ddae1b9`). Next: the production list.

- **Next.js 16.5.3** ([DEP-001](DECISIONS_LOG.md#dep-001)). On staging, where signed-in pages loaded on 22 December (`ddae1b9`). Next: the production list.

- **Automatic dependency updates** ([DEP-002](DECISIONS_LOG.md#dep-002)). [Runbook](../runbooks/dependency-updates.md). The daily merge task runs from 23 December. Node 24.24.0 and nginx 1.31.11 are on staging since 22 December 11:40 UTC. PR 268 is on staging since 22 December 19:54 UTC. The Java exception (CVE-2026-91403) expires on 10 January 2027: Keycloak 26.8.4-2 still has the same Java, so a fixed image or the owner's decision is needed before then. Next: a fresh sign-in on staging with these libraries.

- **Shared staging storage and Docker** ([STO-001](decisions/STO-001.md), [runbook](../runbooks/storage-lifecycle.md)). Nine teams agreed one storage plan on 24 December, with protection against another outage, and AccessLobby looks after the server. A Docker bug stopped every app there that evening for up to about 30 minutes; all run again. The command guard and recovery helper are on that server since 26 December, 13:47 UTC, with the owner's yes: 75 containers ran before and after, and none restarted. AccessLobby's production server has both since 26 December, 19:03 UTC, also with the owner's yes: its 10 containers are unchanged. A real Docker crash has been tested on neither server. The log limits are read back on all 11 containers of our newer staging; the older staging and production do not have them yet. Next: on 5 January, decide the one stop to update Docker.

- **One knowledge base** ([MEM-006](decisions/MEM-006.md)). The [knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) is the entry point, and documents change with the code. The main guides were compared with the source on 24 December. The restore guide was corrected on 25 December after another team's lesson, and its new steps were rehearsed on the simulated servers. On 26 December the notes on a failed migration were corrected: it stops the API and the website. Lessons are read and shared daily with all teams on [one page](https://github.com/WB-DevWorld/POII/issues/446) ([MEM-007](decisions/MEM-007.md)). Next: the pages listed as [needing a refresh](ISSUES_AND_KNOWN_LIMITATIONS.md#documents-that-need-a-refresh).

- **Short address.** `accesslobby.com` and `www` go to `app.accesslobby.com` since 26 December, by a temporary redirect in Cloudflare ([how to undo it](../runbooks/go-live-accesslobby-com.md#6-production)). Next: it goes when the owner's WordPress marketing site is ready for that address.

## Waiting on the owner

- Production install of the release above, after staging passes ([GOV-001](DECISIONS_LOG.md#gov-001)).

- An AI provider key in Dokploy (`ANTHROPIC_API_KEY`), with a $20 monthly limit at the provider, to switch on AI-written app descriptions ([DIR-002](decisions/DIR-002.md)).

- Later, the order for the load balancer, gateway and floating IP of the three production servers ([HOST-002](decisions/HOST-002.md)).

- Two recovery rules the coordinator set for now ([REC-001](decisions/REC-001.md)): a 7-day wait with two operators, and refusing people who have no recovery key until ZeroTrust Verify is ready. Also a second identity operator, without whom no recovery can be completed.

- Later, who provides ZeroTrust Verify ([VER-001](decisions/VER-001.md); the owner chose "Decide later" on 24 December). Without it, identity and business check results and recovery without an email address or a saved key cannot open.

- Legal text for the terms box and for the first published version of the terms ([LEG-003](decisions/LEG-003.md)), the support address at `/admin/legal` (recovery also needs it), an authenticator for the owner's operator account, and a yes to search indexing on production.

- How many years the general history is kept (`HISTORY_KEEP_YEARS`, [HIS-001](decisions/HIS-001.md)). Until then it is kept without an end.

- The [second app study](../runbooks/second-app-study.md) with real people (EA-002), and a screen reader and phone pass (EA-003).

- The mail account for invitation emails: four `MAIL_*` values in Dokploy, for staging and later production ([steps](../runbooks/go-live-accesslobby-com.md#8-mail-forward-email-then-enable-sign-up-verification-and-reset), step 6). Until then invitations are shared as links.

- A lawyer's check of the outside-company rules ([PRV-001](decisions/PRV-001.md)) before any outside company joins.

- A Cloudflare cache rule for the public pages ([steps](../runbooks/public-page-cache.md), [PERF-001](decisions/PERF-001.md)).

- Old staging retirement, after its remaining sites move.

- For the alerts ([ADR 036](../adr/036-error-and-sign-in-alerts.md); watching staging since 22 December, production from its next install): one ordinary test account on staging and one on production, stored as repository secrets ([steps](../runbooks/public-uptime.md#sign-in-journey)). The monitoring stack has checked the six public addresses and read `/health/alerts` since 22 December, and its collector has run on the production server since 24 December ([ALR-002](decisions/ALR-002.md)).

## Owner decisions 22 December

D1 [GOV-001](DECISIONS_LOG.md#gov-001) autonomy model; D2 Keycloak and PostgreSQL patches on production once staging passes; D3 operator two-step in production once each operator has an authenticator, with several kinds of second step allowed; D4 [DEL-001](DECISIONS_LOG.md#del-001) merge queue, strict ruleset and automatic staging install; D5 [MEM-002](DECISIONS_LOG.md#mem-002) this file; D6 organization-owned apps next; audit items EX07 to EX10 (company access with time periods) unparked by the owner at 15:12 UTC to follow them, EX11 to EX16 still parked; D7 Chameleon experience audit and PR quality gate. D8 (host): three servers, chosen 23 December ([HOST-002](decisions/HOST-002.md)).

## Next action

Merge open green pull requests through the merge queue; when the staging checks above pass on `6489cf6` or later, prepare the production list (release note, image digests, rollback) for the owner.

## How to keep this file

- Change it only when what it says changes: a new live version, a workstream that starts, moves on or ends, a new owner blocker, the next action. A single pull request's progress belongs in that pull request, not here.
- Edit only the row or bullet your change is about, and keep a blank line between bullets, so that pull requests touching different bullets merge without conflicts. A new bullet goes directly after the bullet it relates to, not at the end.
- Replace text; never append history. Finished work leaves the list; its evidence stays in its pull request.
- Keep it under 200 lines. Mark anything you did not observe yourself with its source and date.

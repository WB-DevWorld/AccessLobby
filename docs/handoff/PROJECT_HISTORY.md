# Project history

[Shared memory](README.md) · [Current status](STATUS.md) · [Retrospective](PROJECT_RETROSPECTIVE.md) · [Lessons](LESSONS_LEARNED.md) · [Decisions](decisions/README.md)

What was built, why, what went wrong and what is still open, from the first commit on 24 September 2026. **Covers up to 25 December 2026, 22:20 UTC, main at [`8e165cb`](https://github.com/WB-DevWorld/AccessLobby/commit/8e165cbd26b8c25390bc0cd0ec09b064c1e309e9).** It is refreshed every day ([MEM-007](decisions/MEM-007.md)). For what runs where today, read [STATUS.md](STATUS.md), not this file.

## How far to trust this

| Source | What was reviewed |
| --- | --- |
| Git | The whole history: 523 commits, 24 September to 23 December 2026 |
| Pull requests | The list of all 311: 288 merged, 17 closed without merging, 6 open (all dependency updates). Titles, dates and links to tasks; not every description or diff |
| Issues | Titles and states of all 28 (17 open), and the text of the main open ones |
| Task conversations | All 51 since 12 December opened. About 26 read in full or nearly so. The longest were read through an extract: the owner's messages, decisions, the opening of each reply, and passages about problems and corrections |
| Repository documents | Decisions, architecture records, handoff guides, runbooks and test-round notes, read where a claim depends on them |
| Added since | 24 and 25 December come from the merged pull requests, their decisions and STATUS.md, not from reading each conversation in full. The counts above are those of 23 December |
| **Not available** | Most conversations before 12 December. For 24 September to 11 December this history rests on Git, issues and documents. The owner's early papers, summarised on 24 December, are in [origins and early choices](PROJECT_ORIGINS.md) |

Three labels are used below. **Fact** is supported by a commit, pull request or recorded observation, and is the default. **Conclusion** is our reading of the facts. **Recommendation** is advice; those live in [NEXT_STEPS.md](NEXT_STEPS.md).

Status words mean exactly what they say: *merged* is in main, *on staging* is installed there, *production* is what real people use. Everything merged since 14 December is **not** on production.

## Where each kind of knowledge lives

| Looking for | File |
| --- | --- |
| Project history | This file |
| Retrospective, and what we would do differently | [PROJECT_RETROSPECTIVE.md](PROJECT_RETROSPECTIVE.md) |
| Lessons learned, tied to tasks | [LESSONS_LEARNED.md](LESSONS_LEARNED.md) |
| Technical decisions | [Architecture records](../adr/), [decisions/](decisions/README.md) and the closed [decisions log](DECISIONS_LOG.md); the ones that shaped the product are [summarised below](#decisions-that-shaped-the-product) |
| Known issues and technical debt | [ISSUES_AND_KNOWN_LIMITATIONS.md](ISSUES_AND_KNOWN_LIMITATIONS.md) |
| Recommendations | [NEXT_STEPS.md](NEXT_STEPS.md#recommendations) |
| Guide for AI agents | [AGENTS.md](../../AGENTS.md) for the rules, [AI_HANDOFF_INSTRUCTIONS.md](AI_HANDOFF_INSTRUCTIONS.md) for how to work here |

## The story in ten phases

| When (2026) | What happened | Evidence |
| --- | --- | --- |
| 24–25 Sep | **Foundation.** Web app, identity API, two separate databases and Keycloak kept private behind a restricted gateway, with a separate example app proving sign-in from outside | PRs [1](https://github.com/WB-DevWorld/AccessLobby/pull/1), [13](https://github.com/WB-DevWorld/AccessLobby/pull/13), [14](https://github.com/WB-DevWorld/AccessLobby/pull/14); [ADR 001](../adr/001-iam-and-identity.md)–[003](../adr/003-deployment-and-session.md) |
| 27 Sep – 2 Oct | **First usable product.** Joining and linking apps, shared sign-out, account pages, organizations, app registration, an installable web app, a first protected app (Enben Notes) | PRs [17](https://github.com/WB-DevWorld/AccessLobby/pull/17), [18](https://github.com/WB-DevWorld/AccessLobby/pull/18), [26](https://github.com/WB-DevWorld/AccessLobby/pull/26), [37](https://github.com/WB-DevWorld/AccessLobby/pull/37)–[58](https://github.com/WB-DevWorld/AccessLobby/pull/58) |
| 3 Oct – 22 Nov | **No commits on main.** The repository does not record why | Git history |
| 23–25 Nov | **WordPress connector**, early test versions, with real single sign-on between two sites | PRs [62](https://github.com/WB-DevWorld/AccessLobby/pull/62)–[70](https://github.com/WB-DevWorld/AccessLobby/pull/70); [ADR 013](../adr/013-wordpress-first-party-consolidation.md) |
| 25 Nov – 5 Dec | **Operator console** in five rounds, then readiness rounds of about a dozen fixes each | PRs [73](https://github.com/WB-DevWorld/AccessLobby/pull/73)–[91](https://github.com/WB-DevWorld/AccessLobby/pull/91), [104](https://github.com/WB-DevWorld/AccessLobby/pull/104)–[132](https://github.com/WB-DevWorld/AccessLobby/pull/132) |
| 7–12 Dec | **Preparing to be used by others.** Staging through Dokploy, one shared memory, the public repository cleaned, official Keycloak image, peer integration kit | PRs [137](https://github.com/WB-DevWorld/AccessLobby/pull/137), [140](https://github.com/WB-DevWorld/AccessLobby/pull/140), [146](https://github.com/WB-DevWorld/AccessLobby/pull/146), [149](https://github.com/WB-DevWorld/AccessLobby/pull/149), [153](https://github.com/WB-DevWorld/AccessLobby/pull/153) |
| 12–15 Dec | **Launch review said no**, then about 30 pull requests closed most gaps. Production installed on its own server on 14 December | [T06](#t06), [T07](#t07), [T08](#t08); PRs [181](https://github.com/WB-DevWorld/AccessLobby/pull/181), [199](https://github.com/WB-DevWorld/AccessLobby/pull/199), [214](https://github.com/WB-DevWorld/AccessLobby/pull/214) |
| 15–19 Dec | **First real app.** Matlao moved to the new staging, then a pilot on production on 18 December. POII and DonLoft registered on staging. Account data download, two-step methods and calmer sign-in pages | PRs [215](https://github.com/WB-DevWorld/AccessLobby/pull/215)–[232](https://github.com/WB-DevWorld/AccessLobby/pull/232) |
| 21–22 Dec | **Taking ownership.** Reviews of the whole product; merge queue, automatic staging installs, automated patches, alerts, release reports, quality gate, one file per decision | [T21](#t21)–[T33](#t33) |
| 22–23 Dec | **Building the rest.** Company-owned apps and time-limited access, app directory, email invitations, developer tools, recovery, services and AI agents, rules for outside companies, three-server production. 85 commits in two days, most of them behind a switch or awaiting a signed-in look | [T34](#t34)–[T50](#t50) |

## Task by task

Every task since 12 December, in the order it started. "Left" is what remained on 23 December. The lesson from each task is in [LESSONS_LEARNED.md](LESSONS_LEARNED.md) under the same number.

### Getting ready to launch (12–19 December)

| Task | What and why | What changed | Difficulty and answer | Result and what is left |
| --- | --- | --- | --- | --- |
| <a id="t01"></a>T01 Go live | Clean the public repository, then run production preparation and coordinate the other tasks | PRs 146, 163, 164, 166–168, 172, 174, 175, 177, 179, 183, 191, 199, 211, 214, 216 | Every merge needed a hand-assigned turn. The sign-up answer said "open" on a deployment where it was closed, because one setting did not reach the API (fixed in 212) | Production on `94baac1` since 15 December, restore test passed. Left: the next production release |
| <a id="t02"></a>T02 Unblock new accounts | New people could not enter the first connected app | PRs 165, 170, 173; [ADR 028](../adr/028-verified-email-for-open-sign-up.md)–[030](../adr/030-app-logos.md) | Sign-up was open without email verification while the app required a verified address. Setup now refuses that combination | Accepted on staging |
| <a id="t03"></a>T03 Safe sign-in renewal | Apps needed longer sign-ins without weakening them | PRs 169, 171, 176, 178, 202, 204, 205, 208; [ADR 025](../adr/025-long-sessions-per-app-length-and-step-up.md) | Raising the length for everyone was replaced by "Keep me signed in", which gives 30 days only to those who tick it. Blocks on ended sign-ins were made to outlast it first | On production since 14 December. Each app must renew safely on its side |
| <a id="t04"></a>T04 Learn the design guidance | One written standard for every screen | No code; the gap list led to T11 and T30 | The guidance lived outside the repository, so other agents could not see it | Used by all later interface work |
| <a id="t05"></a>T05 Account settings | Check that people can really manage their account | PRs 180, 192, 197; [ADR 032](../adr/032-connected-apps-disconnect-and-app-deletion.md) | Settings existed, but on a page nothing linked to | Every setting on one page; connected apps and Disconnect added |
| <a id="t06"></a>T06 Launch review | Decide honestly whether it was ready | PRs 181, 185, 187 | All 667 automated tests passed, and the answer was still no: password rules, sign-up limits, legal pages, monitoring and renewal were missing | Most gaps closed within two days. [Issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) stays open |
| <a id="t07"></a>T07 All screen sizes | Test and correct every page from phone to desktop | PRs 182, 184, 186, 188, 189 | Old sign-in styles stayed in caches because their address never changed; addresses now carry a content hash. The first explanation of a flaky check was wrong | Accessibility and width checks run in CI |
| <a id="t08"></a>T08 Follow-ups | Close smaller findings from T06 | PRs 190, 193, 198, 206, 209 | Handoff notes edited by every pull request caused repeated conflicts and 20–25 minute re-runs | Done. The conflict problem was solved later in T23 |
| <a id="t09"></a>T09 POII | Brief another team and register its app | PRs 194, 200 | The two teams' briefs disagreed on the client type, and one of our own instructions about ended sessions needed correcting | Registered and active on staging. [Issue 8](https://github.com/WB-DevWorld/AccessLobby/issues/8) open |
| <a id="t10"></a>T10 Choose a host | Decide where production should run | PR 195; [HOST-001](DECISIONS_LOG.md#host-001) | Sharing a server with other systems was cheaper but tied sign-in to them | Own server; amended by T49 |
| <a id="t11"></a>T11 One look for emails and sign-in | Bring emails and sign-in pages into the same design | PRs 196, 203 | Three places each had their own colours; one token source now feeds all | Done. Expired and misdirected email links explain themselves |
| <a id="t12"></a>T12 Sign-ups per app | Let app owners open and close sign-up | PRs 201, 207; [ADR 033](../adr/033-app-sign-up-open-or-closed.md) | A browser test matched a hidden second copy of the page while it was loading | Done. The wording was corrected in T32 |
| <a id="t13"></a>T13 API style | Check whether the API should change style | PR 210; [API-001](DECISIONS_LOG.md#api-001) | Counting calls per page showed duplicates, not a need for another protocol | Stays REST; extra calls removed |
| <a id="t14"></a>T14 Move the first app's staging | Move it to the new staging and retire the old | PRs 213, 215, 217, 220, 227 | A DNS proof belonged to the old environment, and accounts do not carry across. A one-time secret was lost and had to be made again, and our own extra check compared a value with a stray line ending, so it could never pass | Moved. The old staging still serves a few sites |
| <a id="t15"></a>T15 DonLoft | Register a third app | PR 219 | An upstream package change blocked every build the same day (see T17) | Active on staging. [Issue 9](https://github.com/WB-DevWorld/AccessLobby/issues/9) open |
| <a id="t16"></a>T16 Activation from the console | Replace a script run by hand with a powerful password | PR 218; [ADR 034](../adr/034-activation-from-the-operator-console.md) | Needed a private worker with its own narrow account; main moved three times in a day under it | On staging. Production still uses the runbook |
| <a id="t17"></a>T17 Every page for real users | Walk through every page and finish what was missing | PRs 221, 225 | Alpine replaced a package. The first fix pinned the checksum of an error page; the correct one moved to the new package after checking the signed index | Data download, deletion requests and support contact merged |
| <a id="t18"></a>T18 Two-step sign-in | Encourage and widen two-step sign-in | PRs 222, 224, 226, 228–230, 232, 233; [ADR 035](../adr/035-two-step-sign-in-reminder.md) | The owner, not a test, found that "Use a different method" scrolled the page behind an open pop-up | On staging: reminder, passkeys, security keys, recovery codes |
| <a id="t19"></a>T19 Pilot on production | Let the first app use production | PR 223 | Activation was still by hand and needed the sign-in administrator's password. A second person reviewed the app first | Pilot active since 18 December |
| <a id="t20"></a>T20 Calmer sign-in page | Refine every sign-in step | PR 231 | Only real screenshots showed what was wrong | On staging |

### Taking ownership (21–22 December)

| Task | What and why | What changed | Difficulty and answer | Result and what is left |
| --- | --- | --- | --- | --- |
| <a id="t21"></a>T21 Audit files | Read an outside audit and decide what to act on | Plan items EX01–EX16 | It showed that an app belonged to a person, not a company, although companies were the main customers | EX01–EX10 built since; EX11–EX16 parked |
| <a id="t22"></a>T22 Design files | Compare the full design standard with the product | Proposal accepted, built in T30 | Large, overlapping source files | Done |
| <a id="t23"></a>T23 Ownership review | Find what blocks safe, fast delivery | PRs 246, 249, 250, 255; [GOV-001](DECISIONS_LOG.md#gov-001), [DEL-001](DECISIONS_LOG.md#del-001), [MEM-002](DECISIONS_LOG.md#mem-002) | Production was far behind main, merges were ordered by hand, and memory was a file everybody edited | Merge queue, short status file, one file per decision |
| <a id="t24"></a>T24 Update the sign-in engine | Apply Keycloak security fixes | PR 235; [IAM-PATCH-001](DECISIONS_LOG.md#iam-patch-001) | An upgrade changes its database, so going back needs a backup | On staging. Production waits for the owner |
| <a id="t25"></a>T25 Sign-in downtime | Installs stopped sign-in for more than three minutes | PRs 241, 257, 267 | Fixed to 78 seconds, then it doubled again unnoticed as a setup script grew from 32 to 66 commands. Now 40 commands and measured on each install | 67–82 seconds in ten of eleven installs, one of 93 with unknown cause |
| <a id="t26"></a>T26 Companies own apps | Apps, access and time limits for companies | PRs 234, 254, 271, 278, 284, 293, 295, 303, 305, 307, 309, 312, 315; [OWN-001](decisions/OWN-001.md) and following | The first design broke the check that a release can be undone; it was redesigned without touching existing tables | On staging. Signed-in acceptance left |
| <a id="t27"></a>T27 Turn on what was off | Many finished features were never switched on | PRs 236, 243, 245, 300; [STG-CD-001](DECISIONS_LOG.md#stg-cd-001) | A failed install left a half-made container; the next one took staging sign-in down for about 14 minutes. Installs now stop first ([REL-004](decisions/REL-004.md)) | Merges install on staging by themselves |
| <a id="t28"></a>T28 Automatic patches | Stop updating by hand | PRs 238, 244, 251, 265, 268; [DEP-002](DECISIONS_LOG.md#dep-002) | A new flaw in a base image blocked every pull request; the unused package was removed | Weekly proposals; small safe groups can merge alone |
| <a id="t29"></a>T29 Alerts | Learn about failures before people complain | PRs 240, 242, 256, 281; [ADR 036](../adr/036-error-and-sign-in-alerts.md) | GitHub ran the 15-minute check about five times a day. The owner already had a monitoring system, which now does the prompt checks | Live on staging. The sign-in journey needs test accounts |
| <a id="t30"></a>T30 Quality gate | Make every change answer for the person using it | PRs 239, 252, 266, 270, 285, 288, 291; [audit](../ui/EXPERIENCE-AUDIT.md) | The new outage page went down together with everything else; it became a separate service | Required on every pull request |
| <a id="t31"></a>T31 Split the API's main file | One file held every route | Prepared, **not merged** | It conflicted with every feature being built, so it waited while the file doubled in size | Left: 1,842 lines and 221 routes in `main.ts` on 23 December |
| <a id="t32"></a>T32 Sign-up wording | Pages said sign-up was open to people who could not enter | PR 248; [SIGNUP-001](DECISIONS_LOG.md#signup-001) | The text was written separately from the rules that decide entry; it is now worked out from them | On staging |
| <a id="t33"></a>T33 Prove releases | A green run did not mean something was installed | PRs 247, 253, 273; [REL-002](DECISIONS_LOG.md#rel-002), [DEL-003](decisions/DEL-003.md) | The same commit was tested twice and tools rebuilt each time | Merge to staging took 30–67 minutes before; about 11 in a later measurement. A signed-in check needs test accounts |

### Building the rest (22–23 December)

| Task | What and why | What changed | Difficulty and answer | Result and what is left |
| --- | --- | --- | --- | --- |
| <a id="t34"></a>T34 Product families | People could not tell what AccessLobby offers | PRs 272, 299; [PRD-002](decisions/PRD-002.md) | Several documents listed six to twelve products; the owner chose seven names | On staging, each with its real state |
| <a id="t35"></a>T35 Feature list | One honest list of done and not done | A 204-row checklist, kept outside the repository | The first count, 181, missed rows because the sources had not been read to the end | On 22 December 28 rows were live and 114 not started; many have been built since and the list needs a recount |
| <a id="t36"></a>T36 App directory | Let people find apps whose owner wants that | PRs 275, 296, 298, 318, 361, 372, 390; [DIR-001](decisions/DIR-001.md)–[005](decisions/DIR-005.md), [INS-003](decisions/INS-003.md) | A new container network could not start on the shared staging server: no address range was left | On staging. AI-written text needs a provider key |
| <a id="t37"></a>T37 Email invitations | Invite people without knowing their ID | PRs 277, 301, 304; [ADR 037](../adr/037-private-mail-worker.md) | A public web process should not hold mail credentials, so a private worker sends | On staging. Needs a mail account; links work meanwhile |
| <a id="t38"></a>T38 Foundations | App totals, choosing one organization, service identities, consent | PRs 274, 290, 316, 322, 324–326, 328, then 352, 359, 374, 384, 386 | Built only what holds whichever way open policy questions are answered | On staging; the consent parts are switched off |
| <a id="t39"></a>T39 Recovery without email | A way back for people who lose their address | PR 276; [REC-001](decisions/REC-001.md) | Three other merges overtook it, about 25 minutes lost each time | On staging. Needs a second operator |
| <a id="t40"></a>T40 Privacy rules | Rules before any outside company joins | PRs 280, 283, 320, 330, 360; [PRV-001](decisions/PRV-001.md), [EXT-003](decisions/EXT-003.md) | Draft legal pages named the wrong company and a retention time that differed from the settings | Built and switched off. Needs a lawyer, a trial and the owner |
| <a id="t41"></a>T41 Developer tools | Let another team integrate without asking us | PRs 282, 292, 294, 308, 311, 317, 323, 363, 376; [DEV-001](decisions/DEV-001.md) and following | Many small shared lists in the code caused conflicts | On staging: `/developers`, a Node kit, connection checks |
| <a id="t42"></a>T42 Safer operators | Limit what one operator can do alone | PRs 306, 313, 319; [ROL-001](decisions/ROL-001.md), [ROL-002](decisions/ROL-002.md) | A hung browser check held the queue for 23 minutes; it now has a time limit | On staging. The second-person rule starts with a second operator |
| <a id="t43"></a>T43 Branches and teams | Arrange a company and give apps to a team | PRs 286, 310; [UNIT-001](decisions/UNIT-001.md) | Carrying another branch's head conflicted again after it was squashed | On staging. Signed-in look left |
| <a id="t44"></a>T44 WordPress for real sites | From experiment to something a site can install | PR 289; [WPP-001](decisions/WPP-001.md) | The test relay lost files: 34 in 32 rounds, then none in 28 after the fix | Beta, disposable sites only. [Issue 59](https://github.com/WB-DevWorld/AccessLobby/issues/59) |
| <a id="t45"></a>T45 Large companies | Staff import and company sign-in | PRs 287, 302; [SCIM-001](decisions/SCIM-001.md), [SSO-001](decisions/SSO-001.md) | This changed an earlier rule, so the owner decided first | Built, switched off, never tried with a real company |
| <a id="t46"></a>T46 AI controls | Learn from a sister project's AI features | PR 297; [AIC-001](decisions/AIC-001.md) | A run could outlast its lease and be paid for twice; the lease is renewed and failed runs are counted | On staging; no provider key yet |
| <a id="t47"></a>T47 Check the first app's setup | Compare what it does with what we require | A review for that team | It showed untrue "not a member" messages after our contract gained new states | Its team merged the changes; some steps wait for its release |
| <a id="t48"></a>T48 26 December launch | Keep a dated status other teams can read | PRs 314 (closed), 319; [MEM-004](decisions/MEM-004.md) | Status-only pushes to an open pull request started test runs | Status lives on a branch. The opening moved to 28 December |
| <a id="t49"></a>T49 Three servers | Keep sign-in up when one server is lost | PRs 327, 329, 331, 339, 364, 381, 385; [HOST-004](decisions/HOST-004.md); [ADR 038](../adr/038-three-server-production.md) | The rehearsal found that after a full stop neither app server could become healthy without the other. A last fix was pushed seconds before the merge and missed it, so it needed another pull request | Installed with test data; six failure tests lost no saved change. Not live |
| <a id="t50"></a>T50 Separate the hosting tool | Keep the deployment tool apart from the servers it manages | Outside this repository | A new tool must never be reachable before its owner account exists | Set up; moving projects is a separate step |
| <a id="t51"></a>T51 Share what we learned | This history, retrospective and lessons, here and for the storefront team | [MEM-005](decisions/MEM-005.md) | Three months of evidence, some of it private, had to become public documents without private details | Refreshed every day since 25 December |
| <a id="t52"></a>T52 One knowledge base | Another team should be able to take over from the documents alone | [PR 358](https://github.com/WB-DevWorld/AccessLobby/pull/358); [MEM-006](decisions/MEM-006.md) | Many guides described early December or September, and five migrations were missing from the architecture guide. The reasons from before September existed only on the owner's computer | Knowledge index, maintenance rules, a test that finds unlisted guides, guides compared with the source |
| <a id="t53"></a>T53 Shared server storage | Staging's disk filled, and then Docker crashed and stopped every team's apps for up to about 30 minutes | PRs 366, 392; [STO-001](decisions/STO-001.md); [issue 367](https://github.com/WB-DevWorld/AccessLobby/issues/367) | Several teams had each built a clean-up tool. Ours was withdrawn for one shared plan | Plan agreed by nine teams; log limits merged. The command guard and recovery helper wait for the owner's yes |
| <a id="t54"></a>T54 Check against a security standard | Find what is missing by comparing with a public list, not from memory | PRs 378, 383, 387, 389, 394; [SEC-006](decisions/SEC-006.md), [SEC-007](decisions/SEC-007.md), [DEL-005](decisions/DEL-005.md) | Each settings change lengthened the sign-in pause, so the settings job was made faster too | On staging: stricter passwords, sign-out and cookies; pause per install about 30 seconds |
| <a id="t55"></a>T55 Public status page | People need an answer when AccessLobby itself is down | PR 382; [STS-001](decisions/STS-001.md) | It must not run on the servers it reports on | Live since 26 December 2026 |
| <a id="t56"></a>T56 Shared commerce rules | Several shops and teams need one meaning for each fact | PRs 375, 379; [COM-001](decisions/COM-001.md) | A debate between teams, held in issues, before any code | Proposed; nothing built. The owner decides after the opening |
| <a id="t57"></a>T57 Sign-in for more teams | Tool Tracker, ERPNext staff and the CETECH shop asked to join | Issues [344](https://github.com/WB-DevWorld/AccessLobby/issues/344), [365](https://github.com/WB-DevWorld/AccessLobby/issues/365), [398](https://github.com/WB-DevWorld/AccessLobby/issues/398) | Requests in our issues waited up to ten hours on 24 December, until they became part of a regular check | The shop's sign-in is active on production, without a real sign-in yet |
| <a id="t58"></a>T58 Company access that renews itself | Access from a job or team rule ended without warning | PRs 362, 391; [AREV-002](decisions/AREV-002.md), [RENEW-001](decisions/RENEW-001.md), [NOTE-001](decisions/NOTE-001.md), [DLV-001](decisions/DLV-001.md) | Node's address block list also refused good addresses; a unit test caught it | On staging; sending notices to apps is switched off |
| <a id="t59"></a>T59 Terms, and stops that survive a restore | Record who agreed to what, and keep withdrawn permissions withdrawn | PR 380; [LEG-003](decisions/LEG-003.md), [RST-002](decisions/RST-002.md) | A backup brings back what people had ended | On staging. Needs the legal text |
| <a id="t60"></a>T60 Results of identity checks | Receive results without keeping the evidence | PR 357; [VER-001](decisions/VER-001.md) | No service exists yet that sends them | Built, switched off; the owner decides later |
| <a id="t61"></a>T61 Steadier delivery | Checks that hang or fail by chance hold everyone up | PRs 371, 373, 388, 395; [REL-005](decisions/REL-005.md) | A lost race for a port and an endless animation each looked like a broken change | Fixed; each release carries a signed list of its components |
| <a id="t62"></a>T62 Learn from all teams | Teams learned the same lessons separately | [MEM-007](decisions/MEM-007.md); [issue 396](https://github.com/WB-DevWorld/AccessLobby/issues/396), [issue 401](https://github.com/WB-DevWorld/AccessLobby/issues/401) | Testing another team's restore lesson on our own steps showed a fault in them | Restore guide corrected; daily review; one [shared page](https://github.com/WB-DevWorld/POII/issues/446) |

## Decisions that shaped the product

A summary of the reasons. The linked records decide.

| Decision | Why | Looking back |
| --- | --- | --- |
| Keycloak for sign-in, our own API for who a person is ([ADR 001](../adr/001-iam-and-identity.md)) | Do not write password and session security ourselves, and keep a person's ID independent of the provider | Right. It allowed upgrades and a planned second sign-in service without changing anyone's ID |
| Match people by issuer and subject, never by email ([constitution](../../PROJECT-CONSTITUTION.md)) | Emails change hands | Right. It is also the rule new teams break most easily |
| Apps keep their own permissions ([ownership](../../OWNERSHIP.md)) | One shared permission database would couple every product | Right. It costs each app more work, which the developer kit reduces |
| Separate databases for sign-in and identity | Limit what one fault or leak can reach | Right. It makes backup and restore a pair that must match |
| REST only ([API-001](DECISIONS_LOG.md#api-001)) | Measured calls were duplicates, not a protocol problem | Right |
| Operators activate apps through a private worker ([ADR 034](../adr/034-activation-from-the-operator-console.md)) | Nobody should type the most powerful password for a routine task | Right, and should have come before the second app |
| Merge queue and automatic staging installs ([DEL-001](DECISIONS_LOG.md#del-001), [STG-CD-001](DECISIONS_LOG.md#stg-cd-001)) | Hand-ordered merges did not scale past two or three parallel tasks | Right, about ten days late |
| Build outside-company features switched off ([PRV-001](decisions/PRV-001.md)) | The engineering could proceed; opening needs law, trial and consent | Reasonable, but it adds code nobody uses yet |
| Three servers with automatic takeover ([HOST-002](decisions/HOST-002.md), [HOST-003](decisions/HOST-003.md)) | Sign-in is a dependency of every other product | Tested with failures, not yet with real traffic |

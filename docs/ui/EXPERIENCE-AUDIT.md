# AccessLobby experience audit

The living list of known experience and accessibility gaps in AccessLobby: the website, the sign-in pages, emails, the operator console and the WordPress connector's screens. The owner adopted it, with the quality gate below, for AccessLobby on 22 December 2026 ([XQG-001](../handoff/DECISIONS_LOG.md#xqg-001)). Other products adopt through their own record.

## How it works

- **Add a finding** in the same pull request that discovers it. Use the next free number. Never reuse or renumber an ID, and never delete a row: change its state.
- **Keep to the reference.** The [design reference](DESIGN-REFERENCE.md) says how things should behave. A finding is where they do not. The [completion review](COMPLETION-REVIEW.md) covers the product as a whole.
- **Who acts.** Engineering takes the next step, unless the row says it needs real people or a decision. Those are the product owner's.
- **Close a finding** by setting its state to `Fixed` and naming the PR and what was checked. A merged change that nobody has checked stays `Open`.
- **Pull requests** answer the [quality gate](#the-pull-request-quality-gate). A result of `Failed` or `Unknown` must cite an `Open` or `Accepted` finding here.
- Record what was observed. Something nobody has tested is `Unknown`, not a pass.

| Severity | Meaning |
| --- | --- |
| S1 | Blocks a person, misleads them about something that matters, or is a critical accessibility barrier. Fix before merging. |
| S2 | A real obstacle or a missing proof for a main journey. Fix before the journey is called accepted, unless the owner records an [exception](#exceptions). |
| S3 | Minor: the person succeeds, with avoidable effort or doubt. |
| S4 | Polish. |

States: `Open`, `Accepted` (the owner decided to keep it; name the decision), `Fixed`.

### Exceptions

Only the owner can accept an S2, and only when no security, privacy, data or critical accessibility protection is given up. The decisions log entry names who is affected, the owner, what reduces the harm, the expiry date and the retest. The finding becomes `Accepted` and returns to `Open` when the date passes. An exception is not a pass. An S1 has no exception.

## Findings

One line per finding. CI checks the ID, severity and state columns.

| ID | Severity | State | Where | Finding | Next step | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| EA-001 | S3 | Open | Apps list, restricted app card | The card and the empty list said to ask "the app’s administrator" and gave no way to do it. They now say who decides, what to send and, when one is set, the support contact. They still cannot name the team that runs the app. Lowered from S2 on 22 December 2026. | Show a contact the app owner has supplied and AccessLobby has reviewed, once organizations own apps. Do not invent a route. Recheck with the second app study. | Local production build with test data, 22 December 2026: `round14-account-browser-smoke.mjs` and screenshots at 390 and 1280 px. |
| EA-002 | S2 | Open | Main journeys, listed as UXJ-01 to UXJ-06 in the [completion review](COMPLETION-REVIEW.md#journeys-that-need-real-people) | No study with real participants. Whether people understand the restricted card and the difference between AccessLobby and an app is unproven. | Run the [second app study](../runbooks/second-app-study.md) (UXJ-03) first. It needs real people. | None recorded in this repository. |
| EA-003 | S2 | Open | Website, sign-in pages, operator console | No screen reader or real phone pass is recorded. Automated axe checks and emulated widths do not replace one. | One pass with NVDA on Windows and one with VoiceOver or TalkBack on a phone, for sign-up, sign-in, recovery and opening an app. | Archived `CURRENT-WORK.md`: the 13 December sweep lists both under "Not checked"; [issue 52](https://github.com/WB-DevWorld/AccessLobby/issues/52) covers the installed app. |
| EA-004 | S3 | Fixed | Identity page, "Download my data" | The page promised "everything AccessLobby holds about you", but each list stops at 1,000 rows and only a `truncated` field inside the file said so. The page now states the limit, how to notice it and where to ask for the rest. | Reopen if someone reaches the limit and cannot get the rest. | Local production build with test data, 22 December 2026: read on the page at 390 px, automated checks passed. |
| EA-005 | S3 | Accepted | Identity page, account deletion | A person can request deletion but cannot complete it. An operator does. | None unless deletion volume makes it impractical. Keep the waiting state clear. | Owner decision [DAT-001](../handoff/DECISIONS_LOG.md#dat-001). |
| EA-006 | S3 | Open | Website and sign-in pages | Speed for real visitors is not measured (largest paint, interaction delay, layout shift). | Read `/admin/speed` after two weeks of real visits and repair what is not "Good". | Emulated slow phone, 24 December 2026: largest content within 0.9 seconds and no layout shift on six pages ([report](../qa/signed-in-load-2026-12-24/README.md)). Since 25 December the website counts it without tracking ([SPD-001](../handoff/decisions/SPD-001.md)); no real visits read yet. |
| EA-007 | S3 | Fixed | Signing in again | People were not brought back to the entry grants page, and operators not to an app's sign-up or logo page or to deletion requests. | None. A test now fails when a signed-in page cannot be returned to. | 22 December 2026: `getting-in.test.ts` covers every page; `account-proxy-continuation.test.ts` covers expiry. |
| EA-008 | S3 | Open | Rarer states on the website | Outage, refusal, expiry and conflict were walked on 22 December 2026, also on the sign-in pages (EA-013 to EA-017). Not walked: partly finished and undone changes that need a real peer app, such as shared sign-out that reaches only some apps. The colour theme and data use can be set back to "System". | Walk those with the handoff checks of EA-011. | `ui-browser-smoke.mjs`, `verify-theme-browser.mjs`, and every notice text in `apps/web/lib` read. |
| EA-009 | S3 | Open | Website and API | Page weight now has a baseline and a budget: a first visit to four main pages is 166 to 178 KB compressed, and CI refuses more than 200 KB. A signed-in load test on a local copy had no failures with 50 people at a time, and sets a limit of 500 ms for 95% of pages with 10 at a time. Still missing: the same on staging, and cost per completed task. | Run the signed-in pages on staging once a test account is stored there. | `ui-browser-smoke.mjs`, local production build, 22 December 2026. [Signed-in load test](../qa/signed-in-load-2026-12-24/README.md), 24 December 2026. On staging only an anonymous one exists: `docs/qa/follow-ups-2026-12-13/load-test.md`. |
| EA-010 | S3 | Open | Website, sign-in pages, emails | English only. Longer translated text and right-to-left layout are untested. | Decide which languages people need before testing them. | One message file per theme, read 22 December 2026. With the English text set right to left, no page overflowed at 390 or 1280 px, 24 December 2026; reading order and icons were not judged. |
| EA-011 | S2 | Open | Handoffs between AccessLobby and apps | No current record shows both sides of each handoff on one release: sign-in and entry, invitation, activation, email and sign-out everywhere. | Run the staging checks in [issue 237](https://github.com/WB-DevWorld/AccessLobby/issues/237) and record what the receiving side shows. | [Completion review](COMPLETION-REVIEW.md#service-handoffs), 22 December 2026. |
| EA-012 | S2 | Open | Production service | This review found no current proof that people can count on recovery and a completed deletion in production. | Close the recovery and operations checks in [issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10). | Not checked live in this review. |
| EA-013 | S3 | Fixed | Restricted account page and home notice, organization page | A restricted person was told to contact "your account administrator", with no way to do it. The organization page used one message for "you are not a member" and "the service is down". | None. Recheck on staging. | Local production build with test data, 22 December 2026: `ui-browser-smoke.mjs`, `account-continuation.test.ts`. |
| EA-014 | S3 | Fixed | Operator console, single records | Nine pages said "the record or your access may have changed" for a wrong ID, a refusal and an outage alike. Two lists reported a failure without a way to try again. | None. Wrong IDs were rechecked on staging `bd4b7dad`, 26 December 2026, signed in as an operator; the refusal and outage wording was not seen there. | Local production build with test data, 22 December 2026: `ui-browser-smoke.mjs`, `admin-record-states.test.ts`. |
| EA-015 | S2 | Fixed | Sign-in pages, and the gateway in front of them | While sign-in restarted, people saw the web server's bare error page. An account paused after wrong tries refused the right password without saying a pause exists, in words that differed from a wrong password. An old sign-in page spoke of an email link; an unknown app and lost cookies gave technical text; signing out ended without a way on; a restricted person was sent to "your administrator". | Recheck on staging a refused sign-in and the sign-out page's last step; the rest was seen there. The outage page covers a restart of the sign-in service alone, not a release (EA-018). Resetting a password cannot say that email is down, because that would reveal who has an account. | Local Keycloak 26.8.4 with the theme, 22 December 2026: 22 situations at 390 px, axe on the new pages at 320 px; `verify-theme-browser.mjs`, `registration_gate_smoke.py`, `test_keycloak_theme.py`. Staging `bea76af`, 22 December 2026, signed out: unknown app, missing page, unusable email link, both expired-step pages (one at 320 px, dark), and the Help link read as intended. |
| EA-016 | S2 | Fixed | Every form on the website, and signed-in pages while the session check is down | A form sent while the service was down, or after access changed, opened a blank page with a line such as "Account unavailable". It did not say whether anything was saved, or how to go on. | None. Recheck on staging. | Local production build with test data, 22 December 2026: `ui-browser-smoke.mjs` sends a form during an outage and goes back; `action-failure.test.ts` covers every form handler. |
| EA-017 | S3 | Fixed | Organization roles and organization type | Two owners who changed the same person's role or the same organization type at once did not see each other's change: the later one won without a word. A change made from an out-of-date page is now refused and the page says it was not saved. | None. The organization type was rechecked on staging `bd4b7dad`, 26 December 2026, from two tabs. The role half needs a second member there. Removing a member now has the same check, on a page that first shows what changes ([MBR-001](../handoff/decisions/MBR-001.md)). | Real API, database and production website build, 22 December 2026: `organization-journeys-smoke.mjs`; `organizations.integration.test.ts`, `organization-types.integration.test.ts`. |
| EA-018 | S2 | Fixed | Every public address, while a release is installed | For about a minute per install, people get a bare "404 page not found" from the server's front proxy. It reads as if the page does not exist, and says nothing about trying again. The sign-in gateway, with its outage page, and the website are themselves stopped until the parts behind them are ready. | Add the [holding page](../runbooks/holding-page.md) to production, with the owner's yes; until then production installs still show the 404. On staging, redeploy the page once so that plain http gets it too. | Staging, 22 December 2026, rollback runs from 15:01 UTC: a browser asked the sign-in address every 1.5 seconds and got the plain 404 for 60 to 65 seconds each time; the website's help page gave the same plain 404 for 76 seconds, after a few seconds of proxy errors. Fixed by PR 285: during the staging install of `deecc16` (22 December 2026, 20:31 UTC), asked once a second, neither address gave the 404. Sign-in gave 9 seconds of proxy errors, then the page for 78 seconds; the website 3 seconds, then the page for 76. The API address showed the page too. |
| EA-019 | S3 | Fixed | Your identity page | "Identity owner: AccessLobby" said that the person's identity belongs to AccessLobby. The connected apps page says the opposite: the account is the person's. It now says "Managed by". | None. | Source read and local production build, 22 December 2026. |
| EA-020 | S3 | Fixed | Managing an app, sign-up card | "N people have joined" also counted people who were only given access before the count existed, and people who have since left. The page now says what the number counts. | None. | Migration `025_application_signup.sql` and `applications.ts` read, 22 December 2026. |
| EA-021 | S2 | Fixed | Connected apps, disconnecting | "Signs you out of that app everywhere" promised more than AccessLobby can do. It ends the sign-ins it has recorded; the app signs the person out when it next checks, and an app that does not check may not (ADR 032, decision 1). The page now says so. | None. Whether each live app really checks is EA-011. | ADR 032 and `account-connections.ts` read, 22 December 2026. |
| EA-022 | S2 | Fixed | Sign-in pages, authenticator app setup | A person who took more than 5 minutes had to sign in again and got a new QR code without being told. Codes from the first scan were always refused with "That code did not work". The owner met this on staging. | None. Recheck on staging. | Reproduced and rechecked on a local Keycloak 26.8.4, 22 December 2026: 30 minutes for the step, and the page says to scan again ([MFA-002](../handoff/decisions/MFA-002.md)). |
| EA-023 | S3 | Fixed | Top of every signed-in page, on a phone with doubled text | The button that names the current personal or organization choice was cut to "Personal & orga…". Long organization names were cut too. | None. | Local build, 24 December 2026: 40 pages at 390 px with doubled text showed it. The label now wraps, and `ui-browser-smoke.mjs` checks it. |
| EA-024 | S1 | Fixed | Every page of an organization | Members were shown as 36-character IDs, so nobody could tell who was who, and every member could read the full list. Members now show a name they chose, with the start of their ID, and an owner chooses who sees the list ([NAM-001](../handoff/decisions/NAM-001.md)). | Recheck signed in on staging. | Full audit of 25 December 2026 on a local copy; `ui-browser-smoke.mjs` and `organization-journeys-smoke.mjs`. |
| EA-025 | S3 | Fixed | Member rows on a phone, spoken button names | "Save job" and "Set an end date" were squeezed to one letter per line at 390 px. On four pages a button's spoken name left out its visible words. | None. | `ui-browser-smoke.mjs` at 390 px and axe 4.14.1, 25 December 2026. |
| EA-026 | S2 | Fixed | Member jobs, and every form refused because something changed meanwhile | A job saved from an outdated tab replaced the newer job without a word, and with it what job rules give. Many refusals said that something had changed, but not that nothing was saved. Withdrawing an email invitation was not confirmed. | Recheck on staging. | Found on staging `bd4b7dad`, 26 December 2026. `job-rules.integration.test.ts`, `company-governance.test.ts`, `ui-browser-smoke.mjs`; see [JOB-001](../handoff/decisions/JOB-001.md). |

## The pull request quality gate

Every pull request carries the section "Experience and accessibility quality gate" from the [template](../../.github/pull_request_template.md). The `quality-gate` CI job reads it from the live PR description, and the required `verify` check waits for it.

- **`Person-facing change: no`** needs a reason. CI refuses it when the PR changes website pages, components, styles or public files, design tokens, the sign-in or email theme, or the WordPress connector's screens.
- **`Person-facing change: yes`** needs all eleven rows (Q01 to Q10 and Handoff), each with a result and evidence.

| ID | Look at |
| --- | --- |
| Q01 Need | One person, one task, the problem seen, and whether removing something would do |
| Q02 Fit | Words, look and components against the design reference |
| Q03 Journey | Start, finish, leave and return; the exact page after signing in again; focus after a dialog |
| Q04 States | The states that can occur; an outage never reads as "none"; a refusal names a next step |
| Q05 Correctness | Double submission, changed permission, a competing edit; read the saved result back |
| Q06 Inclusion | Keyboard, screen reader names, contrast, 320 px, 200% text, 24 px targets, plain words |
| Q07 Adaptation | Phone, dark, reduced motion, slow network, changed role; what must not change |
| Q08 Performance | Extra requests and bytes; a slow or failed dependency |
| Q09 Trust | Whose account, who can act or undo, what is disclosed |
| Q10 Evidence | What was checked, by whom, on which build, and what would reopen it |
| Handoff | Whether the result depends on another person, app or service. If so: the success event, and both sides |

| Result | Use it when | Evidence column |
| --- | --- | --- |
| Verified | You observed it on this change | What was checked and where |
| Failed | You observed that it does not hold | An `Open` or `Accepted` finding ID and a short note |
| Unknown | Nobody has checked | An `Open` or `Accepted` finding ID and a short note |
| N/A | The check cannot apply to this change | Why |

A cited `S1` finding that is still `Open` fails the check. If CI fails, edit the PR description and choose **Re-run failed jobs**: no new commit is needed. Pull requests opened by bots that touch nothing person-facing are exempt.

CI proves that the section is complete, not that it is true. Reviewers still read the evidence. An edit made after the check passed is not re-checked until CI runs again.

# AccessLobby completion review

**Baseline of 22 December 2026, source review of main `6489cf6` with the change that added this page. Reviewer: Claude, from source and automated checks. No person has tested against it.**

Ten questions decide whether work is complete. Every pull request that people will notice answers them for that change ([how](EXPERIENCE-AUDIT.md#the-pull-request-quality-gate)). This page answers them for AccessLobby as a whole.

**Result: not complete.** Most checks that need people, devices, real traffic or a second product are `Unknown`. `Verified` below means only what its evidence says: automated checks, usually against test data. It is not staging, production or user acceptance.

Update a row in the pull request that changes its evidence. An untested check stays `Unknown`. Do not turn the rows into a score.

## The ten questions

| ID | Question | Pillars | Requirements |
| --- | --- | --- | --- |
| Q01 | Need: who benefits, and what can be removed? | P01, P02, P03 | CX-01, CX-02, CE-11 |
| Q02 | Fit: does it look, sound and behave like AccessLobby? | P05, P10, P11, P19 | CX-03, CX-04, CX-08 |
| Q03 | Journey: can people start, finish, leave and come back? | P03, P06, P07, P09 | CX-02, CX-06, CA-03, CA-07, CA-08 |
| Q04 | States: can a person tell what is true right now? | P04, P05, P15, P16 | CX-05, CX-07, CA-04, CA-06, CT-03 |
| Q05 | Correctness: does the effect happen once, within authority? | P15, P16, P18 | CE-04, CE-09, CT-01 |
| Q06 | Inclusion: can everyone it is for complete the whole task? | P01, P08, P11 | CX-09, CX-10 |
| Q07 | Adaptation: what changes with context, and what stays protected? | P04, P05, P06, P08, P09 | CX-03, CX-09, CA-01, CA-02, CA-04, CA-05 |
| Q08 | Performance: is it dependable, at a fair cost? | P13, P14, P15, P17, P18 | CE-01, CE-02, CE-03, CE-05, CE-06, CE-07, CE-10, CA-05 |
| Q09 | Trust: who can act, see, correct or undo? | P06, P16, P18 | CA-01, CA-07, CA-08, CE-08, CT-01, CT-02, CT-03 |
| Q10 | Evidence: what improved, who checked, what would reopen it? | P10, P12, P19, P20 | CX-11, CE-11, CT-03, CT-04 |

Pillars: P01 human-centeredness, P02 simplicity, P03 capability, P04 adaptability, P05 predictability, P06 user autonomy, P07 discoverability, P08 accessibility and inclusion, P09 continuity, P10 beauty, P11 craftsmanship, P12 delight, P13 performance, P14 resource efficiency, P15 resilience, P16 trustworthiness, P17 sustainability, P18 engineering excellence, P19 evolvability, P20 continuous learning.

## The 34 requirements

| ID | In short | Status | Evidence or finding |
| --- | --- | --- | --- |
| CX-01 | Know the people, tasks and constraints first | Unknown | EA-002: roles and jobs are written down, but not checked with people |
| CX-02 | Core tasks need no training; expert tools can be found | Unknown | EA-002: nobody has been observed |
| CX-03 | Stable controls, terms, focus and task state | Unknown | EA-008: automated smokes cover the main pages, not every page and state |
| CX-04 | Intentional, fitting visual craft | Unknown | EA-002: no feedback from users on how it looks |
| CX-05 | Every state is designed; nothing unconfirmed looks done | Unknown | EA-008: outage, refusal, expiry and conflict were walked, also on the sign-in pages; partly finished and undone changes were not. EA-017: two conflicts are silent |
| CX-06 | More than one sensible way to do a task | Unknown | EA-003: search and keyboard are automated; touch and assistive paths are not |
| CX-07 | Clear words, consequences and help | Unknown | EA-002: no comprehension test |
| CX-08 | Own brand; shared tokens have meaning and versions | Verified | Automated: `test_design_tokens.py` checks generated files and contrast |
| CX-09 | WCAG 2.2 AA with manual assistive testing | Unknown | EA-003: axe passes on the smoke's pages; no manual pass |
| CX-10 | Language, text growth, names, dates and time | Unknown | EA-010: English only; growth and direction are untested |
| CX-11 | Confidence and delight measured apart from success | Unknown | EA-002: nothing measured |
| CA-01 | What is shown never decides what is allowed | Verified | Automated: API integration tests refuse other people, roles and organizations |
| CA-02 | Explicit preferences that can be reset | Unknown | EA-008: theme and data use can be set; reset on every page is not tested |
| CA-03 | Simple first, advanced within reach | Unknown | EA-002: no walkthrough with a newcomer and an expert |
| CA-04 | Safe fallback when the network is unclear | Verified | Automated: offline and failed-read cases in `pwa-browser-smoke.mjs` and `ui-browser-smoke.mjs` |
| CA-05 | Data saver where it helps | Unknown | EA-009: a lightweight mode exists; its savings are not measured |
| CA-06 | Defined offline scope, cache and recovery | Verified | Automated: only the public offline page and shell files are kept (`pwa-offline-cache-custody.test.ts`); no offline actions exist |
| CA-07 | Personal or organization context is explicit | Verified | Automated: `ui-browser-smoke.mjs` switches context, removes membership and checks the page again |
| CA-08 | Cross-app journeys keep identity, consent and ownership | Unknown | EA-011: not accepted on both sides on the current release |
| CE-01 | Budgets and test profiles per page | Unknown | EA-009: page weight has a budget in CI; time does not |
| CE-02 | Small pages and little wasted work | Unknown | EA-009: weight is measured on four pages; re-rendering and idle work are not |
| CE-03 | Bounded, safe API calls | Unknown | EA-009: limits and timeouts are tested; behaviour under signed-in load is not |
| CE-04 | Data integrity and isolation | Verified | Automated: API integration tests on PostgreSQL cover isolation, races and replays. Query plans at realistic size were not checked |
| CE-05 | Defined cache classes without private leaks | Verified | Automated: private pages send no-store, and cache custody tests keep identity out of the offline cache |
| CE-06 | Infrastructure tuned by evidence | Unknown | EA-009: one anonymous staging load test, 13 December 2026 |
| CE-07 | Availability, monitoring, backup and rollback | Unknown | EA-012: production targets and recovery evidence are open |
| CE-08 | Light methods before AI, with safeguards | N/A | AccessLobby makes no AI calls. Review again if one is proposed |
| CE-09 | Reproducible builds, reviewed dependencies, safe migrations | Verified | Automated: locked installs, image audit and migration rehearsal in CI |
| CE-10 | Cost and resources per useful result | Unknown | EA-009: not measured |
| CE-11 | Trade-offs weighed across qualities | Verified | Read: alternatives and risks are recorded in the [decisions log](../handoff/DECISIONS_LOG.md) |
| CT-01 | Authority and rules hold without the screen | Verified | Automated: negative authorization tests in `apps/api/test` |
| CT-02 | Little personal data; honest export, deletion and consent | Unknown | EA-005, EA-012: export and deletion requests are tested; the full deletion has no current live record |
| CT-03 | Facts, pending and confirmed are kept apart | Unknown | EA-008: enforced per screen, not reviewed across all of them |
| CT-04 | Release gates met; a score never hides a failure | Unknown | EA-002, EA-003, EA-011: open S2 findings |

## Service handoffs

A handoff is complete when both sides were tested and the receiving side confirmed it. The success events are in the [design reference](DESIGN-REFERENCE.md#what-counts-as-success).

| Handoff | Sending side | Receiving side | Result |
| --- | --- | --- | --- |
| Sign in to an app | Automated against a local sign-in service | Not checked with a live app on this release | Unknown, EA-011 |
| Ask for entry to a restricted app | The card explains who decides and what to send | A grant is recorded in automated tests; no real owner has received a request | Unknown, EA-001 |
| Invite someone to an organization | Automated | Automated acceptance and refusal; no real recipient | Unknown, EA-011 |
| Register an app | Automated | Review and activation automated; staging acceptance open | Unknown, EA-011 |
| Verify or reset by email | Automated | Opened in a test mailbox only | Unknown, EA-011 |
| Ask for account deletion | Automated | The operator's part is a manual procedure | Unknown, EA-005 |
| Sign out everywhere | Automated | Two live apps, one briefly unavailable: not checked | Unknown, EA-011 |

## Journeys that need real people

None has participant evidence (EA-002). Technical tests exist for parts of each, and they do not show that people understand it.

| ID | Journey | Status | Next check |
| --- | --- | --- | --- |
| UXJ-01 | Register from an app and return to the exact task | Unknown | A new person starts from a specific task and says whose account they made |
| UXJ-02 | An existing customer links an account and finds an old order | Unknown | Ask for one named order after linking |
| UXJ-03 | Find and open a second app | Unknown | First: run the [second app study](../runbooks/second-app-study.md) |
| UXJ-04 | Find the sign-out choices and predict their reach | Unknown | Ask what will happen before the person presses |
| UXJ-05 | Invite, let into one app, remove | Unknown | One allowed administrator, one refusal, and access after removal |
| UXJ-06 | Explain why an app request is still pending | Unknown | A developer names the exact next action without help |

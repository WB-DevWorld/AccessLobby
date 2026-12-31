# Issues and known limitations

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Current status](STATUS.md) · [Decisions](DECISIONS_LOG.md) · [Recommendations](NEXT_STEPS.md#recommendations)

[Current status](STATUS.md#next-action) owns priority. This guide explains what the observations prove and how to check the outstanding risks. The first section is current; the later ones are dated records from 11 December.

## Known issues and technical debt, 29 December 2026

Read from main at `bb92267`, the open issues, the [experience audit](../ui/EXPERIENCE-AUDIT.md) and [STATUS.md](STATUS.md). Refreshed every day ([MEM-007](decisions/MEM-007.md)). Remove a row when it is fixed; its pull request keeps the evidence.

### Not proven yet

| Gap | Why it matters | What closes it |
| --- | --- | --- |
| Many new pages have had no signed-in look on staging | Tests cannot see confusing or broken journeys | Ordinary test accounts, then the checks in [issue 237](https://github.com/WB-DevWorld/AccessLobby/issues/237) |
| No study with real people, screen reader or real phone (EA-002, EA-003) | We do not know whether people understand it | The [second app study](../runbooks/second-app-study.md) and one pass on each device |
| Handoffs between AccessLobby and apps are not shown on one release (EA-011) | Each side can pass alone and fail together | One recorded journey with both sides |
| Recovery and a completed deletion are not shown on production (EA-012) | People must be able to rely on both | [Issue 10](https://github.com/WB-DevWorld/AccessLobby/issues/10) |
| No test searches every table after an account deletion | Deletion is tested for each known place. A new table that holds a name or address could be missed | A test person with an unmistakable name in every text field, a completed deletion, the clean-up times passed, then a search of every text column |
| The step from "Sign in" to the form takes 2.7 seconds on a slow phone; the goal is 2 at most ([SPD-002](decisions/SPD-002.md)). Measured on staging on 31 December, five visits | It is the first thing a visitor of any connected app does | A smaller stylesheet for the sign-in pages, and design files with a version that browsers may keep; then every sign-in screen looked at again |
| Signed-in load is measured on a local copy only (EA-009) | The limits of the real servers are unknown | The same test on staging, agreed with those who share the server |
| Large-company sign-in, staff import and outside-company sharing were never used | Written against documents, not a real partner | One test directory, one trial company and a lawyer's check, each with the owner's yes |

### Technical debt in the code

| Debt | Effect | Suggested repair |
| --- | --- | --- |
| Shared lists: [`migration-files.ts`](../../apps/api/src/migration-files.ts), [`account-export.ts`](../../apps/api/src/account-export.ts), [`ui-browser-smoke.mjs`](../../infra/scripts/ui-browser-smoke.mjs), [ARCHITECTURE.md](ARCHITECTURE.md) | Parallel changes collide | One small file per feature, collected automatically |
| Request limits are kept in memory, per server | With two servers each allows half the rate ([PERF-001](decisions/PERF-001.md)). Someone whose requests all reach one server gets half; a short burst at sign-in can be twice as large | A shared counter, if measurements show a need |
| Several ways to receive company access: direct, group, job, unit, guest, lent | Hard to explain why someone has access | Watch real use, then merge what overlaps |
| Finished features behind switches | They need upkeep and give no value yet | For each one: a date to try it, or remove it |

### Operation

| Limitation | Effect | Way around |
| --- | --- | --- |
| Installing a release interrupts sign-in, about 30 seconds since 25 December ([DEL-005](decisions/DEL-005.md)); up to 96 before | Short outage at each release that changes something | A quiet hour and the [holding page](../runbooks/holding-page.md); three servers later |
| A failed database migration leaves the API and the website stopped | An install that fails at that step is an outage until somebody acts. Tried on 26 December with a small copy of our step order, not with AccessLobby itself | [Put the previous release back](../runbooks/staging-auto-promotion.md#when-the-migration-fails). Better: run the migration before the old version stops |
| The website and the API hang up before the proxy does | A form sent at that moment is lost with a 502. Rare; the person has to send it again | Repaired in source ([lesson 128](LESSONS_LEARNED.md)); staging and production get it with their next release |
| Staging shares its server with other products | Another product can fill it | Check free space before installing; fixed ranges for new networks ([REL-004](decisions/REL-004.md)) |
| GitHub's scheduled checks run far less often than asked | Late alerts | Prompt alerts come from the owner's monitoring ([ALR-002](decisions/ALR-002.md)) |
| Twenty automated jobs at once | Queues during busy hours | Push once, cancel old runs |
| English only; other languages and right-to-left are untested (EA-010) | Excludes some people | Decide the languages, then test |
| Three WordPress training sites still point at the stopped old staging | Their AccessLobby button fails; passwords are the way in | Connect them to today's staging ([STG-002](decisions/STG-002.md)) |

### Risks

Our own judgement on 24 December 2026 (**INFERRED**). The owner decides which to accept.

| Risk | Likelihood | Effect | What reduces it now | Next |
| --- | --- | --- | --- | --- |
| AccessLobby stops, and no connected app can sign anyone in | Medium | High | Backups, alerts, holding page; apps keep a session for a short time | The three-server production |
| Knowledge and decisions rest with very few people | Medium | High | Runbooks and this knowledge base | A second person who has done each procedure once |
| More is built than people have tried | High | Medium | Switches, staging, honest status | Test accounts, and a limit on untried work |
| The gap between main and production grows | High | Medium | The old release is tested against the new database | A fixed weekly release |
| An AI agent acts on a false text or makes a confident mistake | Medium | High | Rules, merge queue, owner's yes for production | Review of sensitive changes by a second person |
| A supplier's flaw or a changed package | High | Medium | Pinned versions, scans, updates in days | Signed images and a parts list |
| Staging fails because its server is shared | Medium | Low | Fixed network ranges, checks before an install | Its own server |
| Legal texts and consent rules are not reviewed | Medium | High | Outside companies are switched off | A lawyer |

### Documents that need a refresh

- [`integration-contract-v0.1.md`](../integration-contract-v0.1.md) is correct for the routes it names but has grown by adding. Several headings still say "implementation candidate" for parts that run on staging. It should be reordered around what an app must do.
- [`deployment.md`](../runbooks/deployment.md) and [`dokploy-staging.md`](../runbooks/dokploy-staging.md) describe the first installs of September. Use the [go-live runbook](../runbooks/go-live-accesslobby-com.md).
- The table of tasks in [NEXT_STEPS.md](NEXT_STEPS.md) dates from 11 December. Issues 6, 12, 25, 27 and 29 are older than most of the work; what is left was written in each on 24 December.

## Private qualification review

**Follow-up** — The [updated helper](../../infra/operations/promote_staging.py), [workflow](../../.github/workflows/promote-staging.yml) and [dispatch fixtures](../../infra/operations/test_private_qualification_workflow.py) address the three source findings below. In the recorded-installation case an additional check detects absent, moved, annotated or shadowed tags. [R-002](DECISIONS_LOG.md#r-002) records the trade-offs. The actual protected policy and runner remain unverified.

### Findings on the original proposal

[PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139) at `135b692` proposes a manually selected check. Inspect the [workflow](https://github.com/WB-DevWorld/AccessLobby/blob/135b6920e214aeb810758e6c24902f2a8c318036/.github/workflows/promote-staging.yml) and [Python helper](https://github.com/WB-DevWorld/AccessLobby/blob/135b6920e214aeb810758e6c24902f2a8c318036/infra/operations/promote_staging.py). The table records findings on the initial proposal. See [the session checkpoint](IMPLEMENTATION_STATUS.md#session-checkpoint) for follow-up verification. Do not dispatch it from a PR.

The helper restricts its call to `compose.one` for the enrolled target. It checks the environment, configuration fingerprint and preserved IAM and gateway images. Three cases still require attention.

| Case | Observed at the proposed head | Test required before acceptance |
| --- | --- | --- |
| Control plane | With a valid alternate HTTPS origin and synthetic fixtures, `qualify_private` invoked the mock and could pass despite a different enrolled origin. The installation path compares origins. | Reject missing or mismatched policy origin before the first credentialed request. Assert zero transport calls. Exercise exact-match success and check sanitized output. |
| Installed release | A publisher ahead of the installed service caused `installed_source_mismatch`. A valid later tag differing from the bootstrap branch caused `enrolled_baseline_drift`. | Agree which release is being qualified. Verify the accepted installed identity and last completed journal independently of the newest publisher. Distinguish expected lag from drift and fail closed on ambiguous evidence. Never change pins to silence the check. |
| Dispatch isolation | The two workflow job conditions are independent. With installation enabled, `qualify_private` and `promote` could both be selected. A read-only helper does not constrain sibling jobs. | Test the four manual input combinations and the automatic event. Ensure conflicting flags stop before any mutation. Verify eligibility only from enrolled main and confirm no write job for qualification. |

To reproduce locally on the original `135b692` head, use `PrivateQualificationTests.enrolled()` in [the test fixture](https://github.com/WB-DevWorld/AccessLobby/blob/135b6920e214aeb810758e6c24902f2a8c318036/infra/operations/test_promote_staging.py). For the origin test set different reserved HTTPS test origins in policy and environment, use dummy values for all secrets, stub identity parsing with the fixture images and replace `control` with a mock before invoking `qualify_private`. Check the mock call count. For the other cases first confirm the unchanged fixture passes, then vary only the publisher source or only the reported branch, using the tag for the installed source while leaving the original bootstrap branch in place. Keep the journal and any real host outside this test.

The first two cases used synthetic input and mocked transport. The third is workflow inspection. No real key, control plane or runner was exercised. Verify receipts exclude credentials and unnecessary operational identifiers. Review any future fix separately from the IAM lock change.

## Evidence that prevents repeated work

- **Consumer** — Activation succeeded on attempt one. The later callback 502 remains unexplained. [R3.04](https://github.com/WB-DevWorld/AccessLobby/blob/be5140f82c9ac96b6b8400bbad9975f75daa7017/docs/production-readiness/task-ledger.json) requires grant confirmation, a real callback, correct local mapping, a denied local resource, receipt behavior and logout. Isolate the failure before considering any change. Never requeue activation for this diagnosis.
- **WordPress** — Earlier NOT RUN labels for collision refusal and fresh registration were superseded by scoped passes on the training fixture. [R3.08](https://github.com/WB-DevWorld/AccessLobby/blob/be5140f82c9ac96b6b8400bbad9975f75daa7017/docs/production-readiness/task-ledger.json) retains them alongside three-site SSO and logout. The outstanding work covers installed-stack compatibility and emergency recovery with backups. See [ADR 013](../adr/013-wordpress-first-party-consolidation.md) before using draft [PR 60](https://github.com/WB-DevWorld/AccessLobby/pull/60) as historical evidence.
- **Backups** — [Round 23](https://github.com/WB-DevWorld/AccessLobby/blob/be5140f82c9ac96b6b8400bbad9975f75daa7017/docs/production-readiness/round23-continuation.json) records diagnostic source qualification for PR 132 at `5efa657` and main `bbf8dee`. The record grants no installation, selected image or host execution. Resolve provider listing versus writer evidence and verify privacy, integrity and isolated restore. HTTP 400 alone cannot establish privacy.
- **Recovery** — The API requires issuer discovery before listening. An internal-only disposable lab needs its own matching, trusted issuer. Keep recovery of the retained 26.7.4 engine separate from the 26.8.2 candidate and privileged MFA qualification.
- **Stale evidence** — The September facts, 5 December checkpoint, published release, most recent public API observation and local checkout have different scopes. Record each source, UTC time, version and observation method independently.

## Open issues at the 11 December 2026 review

The GitHub query returned 20 open issues. Refresh [the live list](https://github.com/WB-DevWorld/AccessLobby/issues?q=is%3Aissue+is%3Aopen) before acting. [Protect main](https://github.com/WB-DevWorld/AccessLobby/settings/rules/23998346) required a PR and successful `verify` and `iam-smoke` checks, with zero required approving reviews and no listed bypass. Recheck reviewer availability before any proposed policy change. See issue 2.

**Update, 21 December 2026.** Issues 72, 74, 76, 85 and 90 were replaced by [issue 237](https://github.com/WB-DevWorld/AccessLobby/issues/237), which holds only their open acceptance checks. Draft PR 60 was closed unmerged ([ADR 013](../adr/013-wordpress-first-party-consolidation.md) records what was kept). Issues 2, 5 and 7 were closed on 24 December after a check against the source; 6, 12, 25, 27 and 29 each have a comment from that day saying what is left. The table below is the 11 December list. Known experience gaps are in the [experience audit](../ui/EXPERIENCE-AUDIT.md).

| Issue | Subject |
| --- | --- |
| [2](https://github.com/WB-DevWorld/AccessLobby/issues/2) | Repository bootstrap and branch protection. Reconcile approval policy with the observed rule below. |
| [5](https://github.com/WB-DevWorld/AccessLobby/issues/5) | Durable identity and API qualification against PostgreSQL. |
| [6](https://github.com/WB-DevWorld/AccessLobby/issues/6) | Web sign-in, callback, and logout qualification. |
| [7](https://github.com/WB-DevWorld/AccessLobby/issues/7) | Immutable artifacts connected to isolated staging. |
| [8](https://github.com/WB-DevWorld/AccessLobby/issues/8) | POII adoption. |
| [9](https://github.com/WB-DevWorld/AccessLobby/issues/9) | DonLoft adoption. |
| [10](https://github.com/WB-DevWorld/AccessLobby/issues/10) | Production go/no-go, backup, restore, and rollback. |
| [11](https://github.com/WB-DevWorld/AccessLobby/issues/11) | Post-MVP identity and revocation backlog. |
| [12](https://github.com/WB-DevWorld/AccessLobby/issues/12) | Generic consumer registration and conformance. |
| [25](https://github.com/WB-DevWorld/AccessLobby/issues/25) | Account lifecycle and staging onboarding/logout. |
| [27](https://github.com/WB-DevWorld/AccessLobby/issues/27) | Identity clarity and UI reference alignment. |
| [29](https://github.com/WB-DevWorld/AccessLobby/issues/29) | Keycloak login, registration, and logout branding. |
| [44](https://github.com/WB-DevWorld/AccessLobby/issues/44) | First-party application onboarding and admission in staging. |
| [52](https://github.com/WB-DevWorld/AccessLobby/issues/52) | Installed PWA on mobile and remaining auth edge cases. |
| [59](https://github.com/WB-DevWorld/AccessLobby/issues/59) | WordPress connector across sites and external privacy gates. |
| [72](https://github.com/WB-DevWorld/AccessLobby/issues/72) | Operator console round 1. |
| [74](https://github.com/WB-DevWorld/AccessLobby/issues/74) | Operator round 2 covers person controls, lifecycle, activation jobs. |
| [76](https://github.com/WB-DevWorld/AccessLobby/issues/76) | Operator round 3 covers suspension, sessions, organization investigation, private IAM. |
| [85](https://github.com/WB-DevWorld/AccessLobby/issues/85) | Round 4 account, app, and audit features plus live qualification. |
| [90](https://github.com/WB-DevWorld/AccessLobby/issues/90) | Round 5 operator and account improvements with receipt participation. |

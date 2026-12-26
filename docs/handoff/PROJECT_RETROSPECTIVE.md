# Retrospective: what we would do differently

[Shared memory](README.md) · [Current status](STATUS.md) · [History](PROJECT_HISTORY.md) · [Lessons](LESSONS_LEARNED.md) · [Known issues](ISSUES_AND_KNOWN_LIMITATIONS.md)

An honest look at our own work, written on 23 December 2026 by the agents who did much of it. The facts come from the [project history](PROJECT_HISTORY.md); the judgements here are ours. Refreshed every day when something was learned ([MEM-007](decisions/MEM-007.md)).

## In short

AccessLobby has a sound core: people have one lasting identity, sign-in is not home-made, each app keeps its own permissions, and changes can be undone. It is in real use by one pilot app.

Our biggest mistakes were about order, not about design. **If we started again, we would:**

1. Put one real person through one real app on production before building a second set of features.
2. Set up the merge queue, automatic staging installs, automated updates and alerts in week one.
3. Give every environment test accounts on its first day.
4. Release to production every week, in small steps.
5. Decide that companies own apps before creating the first app table.
6. Split code and documents by feature from the start, so that parallel work does not collide.
7. Do security, legal and recovery basics before the operator console.
8. Write the integration guide and code kit before the second app joined.

## What worked, and should be kept

| Approach | Why we would repeat it |
| --- | --- |
| Proven sign-in software behind a restricted gateway | Fixes arrive from its makers, and our own code never stores a password |
| A person ID that does not depend on email or the sign-in provider | Email changes, upgrades and a planned second sign-in service all left it untouched |
| Images pinned by digest, and one record of each release | We can tell what runs, and can go back |
| Database changes that only add, tested with the previous release | Rollbacks were rehearsed before they were needed |
| Refusing when unsure | Unclear results stop an install or a sign-in instead of passing |
| Decisions written when made, with rejected options | New agents could join within minutes |
| Small pull requests with their evidence inside | The proof is found where the change is |
| Measuring before deciding | It overturned several confident guesses, including ours |

## What we would do differently

Each item says what could be better, why our way was less effective, the better way, what it gains, and whether to do it **now** or **later**.

### 1. Finish before widening

*Planning and priorities*

- **Better:** complete one journey for real people, then widen.
- **Why ours was weaker:** on 22–23 December about 85 commits reached main, while production stayed on the 14 December release. Much of that work is switched off or waits for a signed-in look. Unused features still need patches, tests and explanation.
- **Improved approach:** a limit of three unfinished features. A feature counts as finished when a real or test person has used it on staging and it is in the next production list.
- **Benefits:** earlier feedback, smaller releases, less to maintain.
- **When:** now. The next work should be acceptance and a production release, not new features.

### 2. Release to production often

*Workflow*

- **Better:** a small production release each week.
- **Why ours was weaker:** production fell far behind main, so the next update carries many changes, new sign-in software and database upgrades at once, and is harder to undo.
- **Improved approach:** a fixed weekly slot, a short list made automatically from merged changes, and security updates on their own faster path.
- **Benefits:** smaller risk each time, and people receive fixes that already exist.
- **When:** now, with the owner's approval for each release ([GOV-001](DECISIONS_LOG.md#gov-001)).

### 3. Delivery tools first

*Workflow and collaboration*

- **Better:** merge queue, strict rule, automatic staging and separate decision files before parallel work.
- **Why ours was weaker:** from 12 to 22 December a person or coordinator ordered merges. Conflicts in shared notes caused repeated 20–25 minute runs.
- **Improved approach:** what exists now ([DEL-001](DECISIONS_LOG.md#del-001), [DEL-002](DECISIONS_LOG.md#del-002), [DEL-003](decisions/DEL-003.md), [MEM-003](decisions/MEM-003.md)), from the first week.
- **Benefits:** later merges took about 11 minutes to reach staging instead of 30–67.
- **When:** done here. New projects should start with it.

### 4. Who owns things

*Architecture and database*

- **Better:** decide who owns an app, who takes over when that person leaves, and what ends when.
- **Why ours was weaker:** apps belonged to individual people. Companies, end dates, teams and suppliers were then added in more than a dozen linked changes.
- **Improved approach:** one page before any table: owner, member, guest, role, reason for access, start, end, and what is kept afterwards.
- **Benefits:** fewer migrations and simpler permission checks.
- **When:** the model is now right. Simplify overlapping access rules later, after companies have used them.

### 5. Code organised by feature

*Code organisation and component design*

- **Better:** each feature has its own routes, data access, page list and export section.
- **Why ours was weaker:** [`apps/api/src/main.ts`](../../apps/api/src/main.ts) held 1,842 lines and 221 routes on 23 December. A planned split waited for features, and each feature made it larger. It was split on 25 December, by a script and a side-by-side comparison ([CTL-001](decisions/CTL-001.md)). [`ui-browser-smoke.mjs`](../../infra/scripts/ui-browser-smoke.mjs), about 1,450 lines, collides in the same way.
- **Improved approach:** one controller file per feature, small registers collected automatically, and a size limit that CI checks.
- **Benefits:** parallel work without conflicts, and code a new person can find.
- **When:** now, as the first quiet slot after the 26 December launch, with no other API change in the queue.

### 6. Technology choices

- **Better:** keep the main choices; change how we configure the sign-in service.
- **Why ours was weaker:** settings are applied by a script that starts a new Java process for every command. As it grew, so did the outage at each install.
- **Improved approach:** first keep reducing the commands. Then compare one long-running client that uses the admin API, or an import of declared settings, and measure both.
- **Benefits:** a shorter outage and settings that are easier to review.
- **When:** later. Downtime is now measured and mostly within its 90-second limit. Next.js, NestJS, PostgreSQL and Keycloak gave no reason to change.

### 7. Hosting

*Architecture, security and reliability*

- **Better:** separate staging, production and the deployment tool from the start.
- **Why ours was weaker:** staging shares a server with other products, so its network ranges and disk space ran out for reasons outside this project. Production began on a single server, although other products depend on sign-in.
- **Improved approach:** the three-server design ([ADR 038](../adr/038-three-server-production.md)) and a deployment tool of its own.
- **Benefits:** one fault stays in one place.
- **When:** in progress. Moving real people waits for the owner, a restore test there and a rehearsal of going back.

### 8. Security and legal basics first

*Security*

- **Better:** password rules, request limits, alerts, account recovery, legal pages and a limited database account before the first admin screens.
- **Why ours was weaker:** five rounds of operator tools came first; the launch review found these basics missing on 13 December.
- **Improved approach:** a one-page "may a stranger use this?" checklist that must pass before each new feature area.
- **Benefits:** no rushed fixes in the last week.
- **When:** most basics are done. Keep the checklist for every new product.

### 9. Prove journeys, not parts

*Testing, debugging and quality*

- **Better:** a few complete journeys that run after every install with ordinary test accounts.
- **Why ours was weaker:** hundreds of tests passed while a button did nothing visible and a sign-up page was untrue. Long evidence rounds in November and December proved fragments very thoroughly. No study with real participants, screen reader pass or real phone pass is recorded ([EA-002 and EA-003](../ui/EXPERIENCE-AUDIT.md#findings)).
- **Improved approach:** six journeys at most, automated on staging, plus five real people on their own phones.
- **Benefits:** finds what matters to people, with less paperwork.
- **When:** now. Test accounts are the one missing piece.

### 10. API and integration

- **Better:** treat the contract as a product with its own versions and examples.
- **Why ours was weaker:** the first three apps each received a hand-written brief, one with an error. New membership states reached an app that did not know them.
- **Improved approach:** the public [developer guide](decisions/DEV-001.md), the [Node kit](../../packages/node-kit/README.md), and a small test set that each app runs in its own checks.
- **Benefits:** teams connect without waiting for us, and a contract change is noticed at once.
- **When:** guide and kit are done. The test set for apps is next.

### 11. Performance and cost of change

*Performance*

- **Better:** budgets from the first page: calls per page, page weight, seconds of outage, minutes from merge to staging.
- **Why ours was weaker:** each was measured only after it had become a problem.
- **Improved approach:** the budgets that exist now (200 KB per page, 90 seconds per install), plus response time while signed in.
- **Benefits:** slow growth is caught in the change that causes it.
- **When:** the signed-in load test ([EA-009](../ui/EXPERIENCE-AUDIT.md#findings)) now; visitor measurements later, after a privacy decision.

### 12. Documentation

- **Better:** one short page on the present, and separate pages on the past.
- **Why ours was weaker:** status, history and evidence shared one growing file. It was long, conflicted often and mixed old with new. Several guides still describe early December.
- **Improved approach:** [STATUS.md](STATUS.md) for now, pull requests for evidence, files for decisions, and this set for history and lessons.
- **Benefits:** a new person can start in minutes.
- **When:** the structure is done. The [overview](PROJECT_OVERVIEW.md) and [architecture](ARCHITECTURE.md) guides need a full refresh next.

### 13. Working together

*Communication and collaboration*

- **Better:** fewer parallel tasks, each with a named area, and one list of what waits for the owner.
- **Why ours was weaker:** up to a dozen tasks ran at once. They queued for the same files, runners and staging server, messages went to the wrong task, and the owner became the only route for sign-ins, accounts, legal text and approvals.
- **Improved approach:** about four parallel tasks, a file or area owner for each, and one weekly list for the owner sorted by what it unlocks.
- **Benefits:** less waiting and fewer questions.
- **When:** now.

## Our own habits to change

- We sometimes stated a cause before proving it (a flaky check, a changed checksum, the length of an outage). Say "not proven yet" and test.
- We wrote too much evidence for small changes and too little about what a person can now do.
- We called work "done" at merge. The honest words are merged, on staging, tried by a person, in production.
- We built for questions nobody had asked yet. Ask who will use it, and when, before starting.
- We wrote lessons for others and did not read theirs. Another team's restore lesson found a fault in our own steps within an hour of trying it. Read first, and try it here.
- We rehearsed the good case. Rehearse with the older backup, the cut file and the wrong file too.

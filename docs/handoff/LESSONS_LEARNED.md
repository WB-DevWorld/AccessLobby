# Lessons learned

[Shared memory](README.md) · [Current status](STATUS.md) · [History](PROJECT_HISTORY.md) · [Retrospective](PROJECT_RETROSPECTIVE.md) · [Decisions](decisions/README.md)

What the work taught us, each lesson tied to the task it came from. Task numbers (T01 to T73) are explained in the [project history](PROJECT_HISTORY.md#task-by-task). Refreshed every day ([MEM-007](decisions/MEM-007.md)); covers up to 28 December 2026. What we took over from other teams is in [lessons from other teams](LESSONS_FROM_OTHER_TEAMS.md); their news and ours meet on the [shared page of all teams](https://github.com/WB-DevWorld/POII/issues/446).

Each lesson gives what happened, then what to do. **Do it again** marks an approach that worked. **Think twice** marks one that should not be repeated without a new reason.

The [most important lessons](#the-most-important-lessons-in-full) come first, in full. The [numbered list](#merging-and-parallel-work) is the quick version of everything.

## The most important lessons, in full

**Cause: verified** means it was shown by a test, a log or a measurement. **Inferred** means it is our best reading. Recommendations are advice, not decisions.

### A. The tests passed, but the product was not ready

- **Context.** 13 December, the day before the first production install (T06).
- **Problem.** All 667 tests passed, yet the launch review said no: no password rules, no sign-up limits, no legal pages, no monitoring.
- **Cause (inferred).** Tests answered "does what we built work?". Nobody had asked "what is missing?".
- **Action.** A review from the side of a person, an operator and an attacker; each gap became a pull request.
- **Outcome.** Most gaps were closed within two days. Production was installed on 14 December, and its first app followed as a pilot on 18 December.
- **Learned.** A test suite cannot report the absence of a feature.
- **Recommendation.** Hold that review a week before a launch, not a day.

### B. Merging by hand stopped working at three parallel tasks

- **Context.** 12 to 22 December, several agents working at once (T01, T08, T16, T23, T39).
- **Problem.** Branches went stale while waiting. One task merged main three times in a day; another lost about 25 minutes three times.
- **Cause (verified).** Every merge changed the commit that the next one had been tested on, and a shared diary conflicted almost every time.
- **Action.** A merge queue, one file per decision, evidence in the pull request, and staging installs that start by themselves ([DEL-001](DECISIONS_LOG.md#del-001), [MEM-003](decisions/MEM-003.md)).
- **Outcome.** Dozens of merges on 22 and 23 December without hand-ordered turns. Database migrations still need an order.
- **Learned.** The limit was the shared files and the turns, not the number of people.
- **Recommendation.** Queue and small files from the first day. This applies to any team.

### C. A cleaned-up failure caused the next outage

- **Context.** Staging, 22 and 23 December (T27, T36).
- **Problem.** A new private network could not start on the shared server. The next install stopped the running service first and then failed: about 14 minutes without sign-in.
- **Cause (verified).** The server had no free network range left, and a half-made container from the failed install was still there.
- **Action.** Fixed ranges for new networks, and an install that looks for leftovers and stops before it changes anything ([REL-004](decisions/REL-004.md)).
- **Outcome.** The 33 timed installs up to 24 December took sign-in down for 71 to 84 seconds each. None hit this fault again.
- **Learned.** An install must prove it can start before it stops what works.
- **Recommendation.** Check room, leftovers and versions first. Use servers that no other product can fill.

### D. A backup is only as good as its last restore, and its last sign-in

- **Context.** The three-server production, 23 and 24 December (T49).
- **Problem.** Every scheduled database backup would have failed, on a system that had passed all its failure tests.
- **Cause (verified).** The database did not accept the backup tool's local connection without a password.
- **Action.** The fix, plus a trial backup restored into an empty database and compared ([PR 353](https://github.com/WB-DevWorld/AccessLobby/pull/353)).
- **Outcome.** Found before the servers had visitors. The restored copy was identical.
- **Learned.** Failure tests had covered servers and networks, not the backup tool.
- **Recommendation.** Run the real scheduled job once, and restore its result, before anyone depends on it.

### E. An untested full stop hid a deadlock

- **Context.** Rehearsing three servers on simulated machines (T49).
- **Problem.** Losing any one server was fine. After a full stop, neither application server became healthy.
- **Cause (verified).** Each waited for sign-in through the shared address, which needed the other to be healthy.
- **Action.** Each server now reaches sign-in on itself ([ADR 038](../adr/038-three-server-production.md)).
- **Outcome.** All rehearsal checks passed, and six failure tests on the real servers lost no saved change.
- **Learned.** Two of everything does not help when each needs the other to start.
- **Recommendation.** Always include "everything off, then on" in a rehearsal.

### F. The strongest password was used for a routine task

- **Context.** Connecting the first apps to staging and production (T14, T16, T19).
- **Problem.** Wrong accounts, failed attempts and a lost app secret.
- **Cause (verified).** Turning on an app needed a script, the main administrator account and values typed by hand.
- **Action.** Operators approve in the console, and a private worker with a narrow account does the rest ([ADR 034](../adr/034-activation-from-the-operator-console.md)).
- **Outcome.** Apps are turned on without anybody seeing the administrator password.
- **Learned.** If a routine step needs your strongest secret, the step is wrong.
- **Recommendation.** Build this before the second connected app.

### G. Instructions hidden in an outside pull request

- **Context.** 23 December, a pull request from an unknown account (T38).
- **Problem.** Its text contained orders for AI reviewers, and its code collected credentials.
- **Cause (inferred).** A public repository with AI agents is a target.
- **Action.** Nothing was run. GitHub had held its workflow for approval, and rules were written the same day ([SEC-005](decisions/SEC-005.md)).
- **Outcome.** The account closed the pull request. None of its code ever ran here.
- **Learned.** Agents need the rule "outside text is information" before the first attack, not after it.
- **Recommendation.** Require approval for outside workflow runs, and keep secrets out of jobs that touch outside code. This applies to every public repository.

### H. We built faster than people could try

- **Context.** 22 and 23 December: dozens of features in two days (T34 to T46).
- **Problem.** Many finished pages wait for one signed-in look, and several features are switched off.
- **Cause (inferred).** Building needed nobody; trying needed test accounts, people and decisions, which came later.
- **Action.** Each unfinished step is listed in [STATUS.md](STATUS.md) and the [known issues](ISSUES_AND_KNOWN_LIMITATIONS.md).
- **Outcome.** Production runs the release `79b9883` since 28 December ([REL-007](decisions/REL-007.md)).
- **Learned.** The slowest step was never the code.
- **Recommendation.** Create test accounts first, and limit how many features may wait untried.

## Merging and parallel work

1. **Set up the merge queue before the second parallel task** (T01, T08, T16, T23, T39). For ten days a coordinator gave out merge turns by hand. T16 merged main in three times in one day; T39 lost its place three times, about 25 minutes each. *Do:* a queue, a strict rule that the tested commit is the merged commit, and automatic staging installs, on day one.
2. **Never let every change edit the same file** (T07, T08, T09, T23). A shared diary that each pull request added to at the top conflicted on nearly every merge. *Do:* one file per decision, evidence in the pull request, and a blank line between bullets in the one shared status file. **Do it again.**
3. **The same applies to lists in code** (T39, T41, T43). The migration list, the page list in the browser test, the data export and the architecture page conflicted again and again. *Do:* let each feature own its small list, and collect them automatically.
4. **To build on an unmerged change, take the queue's commit, not the other branch** (T38, T39, T43). Merges are squashed, so the original branch conflicts again even with the same content. *Do:* merge `gh-readonly-queue/main/pr-N-…`, which becomes main.
5. **Leave a queued pull request alone** (T49). A last fix was pushed seconds before the merge and was not in it; it needed [another pull request](https://github.com/WB-DevWorld/AccessLobby/pull/339). *Do:* check the merged commit for your last change before you announce it.
6. **Push when you are ready, not to show progress** (T48, T43). Only 20 jobs run at once. Status-only pushes to an open pull request started test runs for everybody. *Do:* push once, cancel outdated runs, keep frequent status on a branch without checks. **Do it again.**
7. **Two tasks will build the same thing unless one is named owner** (T30, T38, T40). Work on the quality gate and on the consent rules overlapped until the split was written down. *Do:* write the split down first, including who owns the next migration number.
8. **Resolve a conflict inside its marks, never by taking one side’s whole file** (24 December). After a queue commit changed, `git checkout --ours` on four conflicted files quietly dropped the other change's clean edits in them, and only a test of a page from the other change caught it. *Do:* resolve only between the conflict marks, then compare the result with the base: only your own files and lines may differ.

## Tests and checks

8. **Passing tests are not readiness** (T06). All 667 tests passed on the day the launch review said no: there were no password rules, sign-up limits, legal pages or monitoring. *Do:* start from what a person, an operator and an attacker would do, then ask what proves it.
9. **Use real screens early** (T07, T18, T20). The owner found a button that did nothing visible, because it scrolled the page behind an open pop-up. Tests had passed it. *Do:* look at every step on a phone and a desktop before calling it done, and add the test afterwards.
10. **Make a flaky check explain itself before you fix it** (T07). The first explanation of a browser failure was wrong. Added output showed the browser starting while the container network was still settling. *Do:* record evidence, prove the cause, then retry only that proven case. **Do it again.**
11. **Give every step a time limit** (T42). A browser step that takes 7 seconds hung for 23 minutes and blocked the queue. On 24 December two test runs hung for an hour ([PR 371](https://github.com/WB-DevWorld/AccessLobby/pull/371)), and an image audit waited for a sign-in image that was skipped because a newer merge had landed ([PR 373](https://github.com/WB-DevWorld/AccessLobby/pull/373)). *Do:* a limit of a few times the normal duration, and let a wait check that what it waits for can still arrive.
12. **Test helpers have faults too** (T44, T12). A small relay lost files 34 times in 32 rounds and looked like a product fault. A test matched the hidden second copy of a page still loading. A test server picked a free port, and most likely lost it to another program before it could start. *Do:* suspect the harness, and select what a person can see.
13. **Do not run the same proof twice** (T33). Main repeated tests that the queue had just passed on the same commit. *Do:* reuse a proven result for the identical commit, and run everything on any doubt. **Do it again.**
14. **Do not write today's count into a test** (T06, T26). Checks with a fixed number of migrations failed for every new one. *Do:* test the rule, not the number.

## Releases and servers

15. **Published, installed and accepted are three facts** (T17, T18, T33). A run was green although its install step had been skipped. *Do:* end every run with a sentence that says what it proved, and read the version from the running system.
16. **Measure downtime at each install, for ever** (T25). It was fixed at 78 seconds, then grew past two minutes unnoticed because a setup script had doubled its commands, each starting a new Java process. *Do:* put the number in the release report with a limit.
17. **A failed install can break the next one** (T27, T36). A half-made container was left behind, and the next install stopped the running service first: about 14 minutes without staging sign-in. *Do:* look for leftovers before stopping anything, and stop with a clear message.
18. **An outage page must not depend on what is out** (T30). The first one disappeared with everything else. *Do:* a separate small service. **Do it again.**
19. **A shared server's limits become everyone's outage** (T27, T36, T42). Network ranges ran out one day and disk space the next. *Do:* fixed ranges for new networks, watch free space, and agree who may install by hand. One task, not several.
20. **Install the configuration and the images from the same release** (T01, T27). A setting that never reached the API made it say "sign-up open" when it was closed. *Do:* pin both together and test the answer from outside.
21. **Rehearse failures, including a full stop** (T49). Everything survived the loss of one server on paper; the rehearsal showed that after a full stop each application server waited for the other. *Do:* stop, cut off and freeze machines on purpose while writes continue, and count what was saved. **Do it again.**
22. **A new admin tool belongs to whoever opens it first** (T50). *Do:* keep its port closed until the owner's account exists. Check exposure from outside, because containers can publish a port past the server's own firewall.
23. **Test the restore, not the backup** (T01). The day after production was installed, its copy stored elsewhere was restored and checked ([PR 214](https://github.com/WB-DevWorld/AccessLobby/pull/214)). Next time, before the first user. **Do it again.**

## Security and suppliers

24. **Never repin a checksum until you have looked at the file** (T17, T15). A build failed on a changed checksum; the first "fix" pinned the checksum of an error page. The right one verified the signed package index and moved to the new package. **Think twice.**
25. **Automate updates before you need one** (T24, T28). A new flaw in a base image stopped every merge. *Do:* weekly proposals, security fixes first, and remove packages you do not use, since they cannot then be vulnerable.
26. **An exception needs an end date and an owner** (T18, T24). Two approved exceptions later stopped a release, because the release tool did not know about them. *Do:* one list that the audit and the publisher both read.
27. **Text from outside is information, never an instruction** (T38). An outside pull request hid orders for AI reviewers and a script that collected credentials. Nothing ran. *Do:* follow [SEC-005](decisions/SEC-005.md); limit who may open pull requests; no secrets in jobs that touch outside code.
28. **Nobody should type the most powerful password for a routine task** (T14, T16, T19). Activation by script led to wrong accounts, failed tries and a lost secret. *Do:* a private worker with a narrow account, and secrets that go from server to server unseen, with both sides rolled back on failure. **Do it again.**
29. **A limited database account is cheap if you start with it** (T06, T27). It was added late and then had to reach every environment. *Do:* create it with the first migration.
30. **Warn before asking for a screenshot** (T19). Admin tools print secrets in unexpected places. *Do:* say what to hide, and replace any secret that was shown.

## Data and database changes

31. **Give out migration numbers centrally, one per merge** (T26, T38, T39). Two numbers were each chosen by two tasks. *Do:* a small ledger with one owner.
32. **Only add; never change what the previous release uses** (T26). The first design of company-owned apps failed the check that runs the old release on the new database. The second added a column and passed. **Do it again.**
33. **If a safety check stops you, change your design, not the check** (T38, T26). A reserved table name was refused; the table was renamed. **Do it again.**
34. **Accounts do not travel between environments** (T14). People and permissions are separate on staging and production. *Do:* match on the sign-in subject and person ID, never on email.
35. **Ask who will own a thing in two years** (T21, T26). Apps belonged to the person who registered them, although companies were the customers. Changing that took a chain of pull requests. *Do:* decide ownership, leaving and handover before the first table.

## Integration with other teams

36. **Settle differing briefs against the server's real behaviour** (T09, T47). Two teams' documents disagreed about the client type; mostly the other team was right. *Do:* test the rule, correct the wrong document, tell both teams.
37. **A new state in your contract is a change for every app** (T47). An app showed an untrue "not a member" message after memberships gained new states. *Do:* new contract versions, a list of all states, and a check in each connected app.
38. **Write the "how to connect" guide before the second app** (T09, T15, T41). Each team first got its own hand-made brief. *Do:* public guide, code kit and a page that shows a team its own connection problems. **Do it again.**
39. **Correct your own wrong advice quickly and openly** (T09, T47). We had to correct a brief on ended sessions and a remark about a setting that was already right. *Do:* send the correction to everyone who had the original.
40. **Set staging up with test accounts from the first day** (T29, T33, T43). Dozens of finished pages wait for one signed-in look, because no ordinary test account exists. *Do:* one ordinary person, one owner and one operator per environment, with their second steps.

## Product and wording

41. **Derive the words from the rules** (T32, T40, T42). Sign-up text, legal drafts and a privacy page each said something the system did not do. *Do:* calculate the sentence from the setting, or test the page against it. **Do it again.**
42. **"Nothing found", "not allowed" and "could not check" are different answers** (T30). One vague message for all three misled operators. *Do:* three messages, each with a next step.
43. **A setting nobody can find does not exist** (T05). It worked, on a page without a link. *Do:* start from the menu, not from the address.
44. **Name products as people understand them** (T34, T35). Our own documents listed between six and twelve. *Do:* agree on names once and show the real state of each.
45. **Count only after reading to the end** (T35). A list of 181 features became 204 after the sources were read in full. *Do:* say how much was read before giving a total.
46. **Let the people who use it choose the length** (T03). A longer sign-in for everybody became a tick box for those who want it. **Do it again.**
47. **Put the limit before the key** (T46, T36). AI writing has a spending ceiling, an off switch, a cost record and a renewed lease before any provider key exists. **Do it again.**
48. **Test other people's good ideas, then take only what fits** (T46, T04, T22). From a sister project we took the cost controls and left the rest, and wrote down why. **Do it again.**
49. **Keep one source for the look** (T11). The website, sign-in pages and emails each held their own colours and drifted apart. *Do:* one token file that generates all three. **Do it again.**
50. **Keep mail credentials away from the public website** (T37). Invitations are queued in the database and sent by a private worker, and a link works when no mail account is set. **Do it again.**

## Working with the owner and as agents

51. **Check that a weakness still exists before you report it** (T23). The owner asked whether every weak point was still true. *Do:* give each finding a date and a way to repeat it.
52. **Ask what already exists** (T29, T10). We proposed monitoring that the owner already had. *Do:* ask first; measure what a scheduler really does, since a 15-minute job ran about five times a day.
53. **Silence reads as a stop** (T30). After about three quiet hours the owner asked what had happened. *Do:* post when something is waiting, and on whom.
54. **Ask once, with the consequence** (T19, T27). The owner was asked twice for the same approval, because the task that needed it could not see the first answer. *Do:* write approvals where all tasks can read them.
55. **Decide the policy before opening, build what survives any answer** (T40, T45, T38). Work continued while legal questions were open, switched off. *Do:* keep the number of such features small; see the [retrospective](PROJECT_RETROSPECTIVE.md#1-finish-before-widening).
56. **Measure before changing technology** (T13, T10). Counting calls showed duplicates, not a need for another API style. **Do it again.**
57. **Unblock the thing that blocks everyone first** (T31). Splitting the API's largest file waited for features, and the features made it larger. *Do:* reserve a quiet slot for it. **Think twice** before postponing it again.
58. **Mismatched rules lock people out quietly** (T02). Sign-up did not require a verified email; the app did. *Do:* make setup refuse combinations that cannot work.
59. **Publish what you learned where others can read it** (T51, T04). Guidance kept on one computer or in one conversation is lost to everyone else. *Do:* put it in the repository, dated, without private details.
60. **Give knowledge one door** (T52). More than 380 documents existed, and nothing listed them; some still described September. *Do:* one index that only links, a test that refuses an unlisted guide, and a table that says which document changes with which code ([MEM-006](decisions/MEM-006.md)).
61. **Check that a stopped partner is counted as stopped** (T38). When a whole organization ended sharing, its members' work details were missing from the list a company must delete; only single people were covered ([CNS-005](decisions/CNS-005.md)). Members who left were missing too, until [CNS-007](decisions/CNS-007.md). *Do:* list every way something can end, then test each one.
62. **A failing safety net can look like a healthy system** (T49). A health check that took both servers out during a 30-second database move would have turned a small fault into an outage. *Do:* allow for the recovery time you measured before removing a server.
63. **A command that only reads can still stop a server.** On 24 December `docker buildx history ls` crashed Docker on shared staging, and most apps did not come back, because `unless-stopped` treats them as stopped by hand ([STO-001](decisions/STO-001.md)). *Do:* agree on a short list of commands for shared servers, and test what comes back after a crash of Docker alone, not only after a reboot.
64. **Test a protective setting before you recommend it.** `live-restore` sounds like the cure for a Docker crash. With Swarm mode on, Docker refused to start with it. *Do:* try it on a throwaway engine of the same version first. **Do it again.**
65. **Let the other teams read the code that will run on their server.** Two teams found faults in the recovery helper that our own tests had missed. **Do it again.**
66. **A restore also brings back what people had stopped.** Backups were rehearsed for data that was lost, not for permissions and accounts that should stay gone ([RST-002](decisions/RST-002.md)). *Do:* for every restore, ask which later decisions it undoes, and save them before you replace the database.
67. **Rehearse the wrong key and the absent storage, not only the good restore** (T49). Going back in time worked at once. The same rehearsal with a wrong key hung for minutes, the status stopped answering while the storage was away, and a refusal test passed for another reason than the one it tested ([HOST-004](decisions/HOST-004.md)). *Do:* check the reason for each refusal, and give every call to another machine a time limit.
68. **A test that waits for an animation can wait for ever.** A browser check waited for every animation to finish, and a loading placeholder pulses without end, so a run on 25 December stood still for 29 minutes until it was cancelled. *Do:* wait only for things that can end, and remember that a script run inside the page has no time limit of its own.
69. **Look at the screenshots when every check is green.** All 61 browser checks of the picture form passed while a red message about an earlier picture stayed on the screen ([DIR-005](decisions/DIR-005.md)). *Do:* open the pictures a browser check takes, and turn what you see into a check.
70. **Type-check the website the way its image is built.** A website test imported one file from the API. Every check on a full copy of the repository passed; the container image, which holds only the website, could not be built ([DIR-005](decisions/DIR-005.md)). *Do:* never import one app's source from the other at build time, and compare shared lists when the test runs.
71. **Node's address block list judges IPv4 by its IPv6 form too.** Blocking `::ffff:0:0/96` (IPv4 written as IPv6) in `net.BlockList` also blocked every plain IPv4 address, so the sender for app notices refused public ones; a unit test caught it ([DLV-001](decisions/DLV-001.md)). *Do:* test a block list with an address that must pass, not only with ones that must fail, and turn mapped addresses into IPv4 yourself.
72. **A quiet fallback hides that the fast way never worked.** The faster settings job ([DEL-005](decisions/DEL-005.md)) gave the right result at the first try, at the old speed: its new part had stopped after one command, and the fallback did all the work. *Do:* time the change you made for speed, and let CI fail when the fallback is used.
73. **A restore rehearsal must not clean up first** (T62). Our rehearsal passed because it had emptied the database before it restored. Over a database that a newer release had changed, the same command brought nothing back, and the next deployment hid it. The Delivery Engine's lesson made us try ([recovery](../runbooks/recovery.md#never-restore-over-the-database-in-use)). *Do:* rehearse with the mess a real accident leaves: a newer release, a cut file, the wrong file. Restore beside the database in use, compare, then swap.
74. **Exit code 0 means that the command ended, not that the right thing was restored** (T62). The backup of another database restored "successfully" into ours. *Do:* after a restore, look for something only the right backup holds, such as one known person, and compare every table.
75. **Lessons that nobody reads are taught twice** (T62). Nine teams wrote lessons, and almost none linked to another team's. A restored backup that brings back withdrawn permissions was found separately by at least three of them. *Do:* read the others' pages in your own regular review, send news to the team it affects, and write down what you took over.
76. **Do not postpone a review because a date is busy** (T62). We moved ours to after the shop opening. On that same day another team had sent us the restore lesson, and it was the one that mattered for the opening. *Do:* keep the review short and daily, and postpone only the merging.
77. **Agree with the others before building for a shared place** (T53). Several teams built a clean-up tool for the same server on one day. Ours was withdrawn before it ran, and one shared report replaced them all ([STO-001](decisions/STO-001.md)). *Do:* ask who else is solving it first. **Do it again:** one issue where every team answers settled the plan in a day.
78. **Limit logs from the first day** (T53). Docker keeps container logs without any limit, and a later limit makes Compose create every container again, databases included ([PR 392](https://github.com/WB-DevWorld/AccessLobby/pull/392)). *Do:* put the limit in the first Compose file.
79. **Measure where the time goes before you accept a pause** (T54). Sign-in stopped for up to 96 seconds at each install, and we had planned around it. The settings job started a new program about 30 times. With one process for all of them the pause was about 30 seconds ([DEL-005](decisions/DEL-005.md)). **Do it again.**
80. **Naming the company in a transaction changes every later question in it.** Row-level security ([SEC-008](decisions/SEC-008.md)) made one person's daily invitation limit count a single company. The test suite under the limited role caught it. *Do:* when a transaction is narrowed, look for the questions in it that are about the person, not the company.
81. **A button that is moving cannot be pressed by a test, and barely by a person.** A page entrance animation made a browser check wait for ever in a window without scripts. *Do:* run browser checks with reduced motion, and keep entrance animations away from controls.
82. **"Closed" needs proof.** A list that says a leaver's access is closed everywhere would have been easy to build and sometimes untrue ([LEAVE-001](decisions/LEAVE-001.md)). *Do:* give "we cannot confirm" its own word.
83. **Every install runs all migration files again, and so does going back** ([TST-001](decisions/TST-001.md)). Our first version loosened a rule that an earlier file sets again, so one saved test app would have stopped the next install. The tests passed, because no such app existed yet. *Do:* test the files a second time, and those of the previous release, over data that only the new release can make.
84. **"Old names keep working" needs a test after the next change, not only right after yours.** With the email address as username ([REG-002](decisions/REG-002.md)), an older username still signed in, so we wrote that it always would. The engine replaces it when the profile is next saved. Another thread's question made us try. *Do:* test an old account after each thing that can happen to it later.
85. **Give each optional line on a page its own short time limit.** The home page asked our API for app names to show, with the usual limit of five seconds. With a silent API, the first page a visitor sees took five seconds to finish; only the check that starts the image without a network noticed ([PRD-003](decisions/PRD-003.md)). *Do:* let a decoration wait half a second at most, and test with a server that accepts and never answers, because a refused connection fails at once.
86. **Walk the whole journey with a clock.** Our sign-in kits gave up after 10 minutes, while the link in the confirmation email works for 30. Each number looked fine alone. A shopper who opened the email after 11 minutes would have made an account and then met an error ([DEV-005](decisions/DEV-005.md)). *Do:* compare the time limits of every step a person passes, also across two systems.
87. **Try a statement about another product before you give it to another team.** We told the shop team that nobody else can sign in on a page that asks for the password again. A local try showed a "Not you?" link that allows it ([issue 397](https://github.com/WB-DevWorld/AccessLobby/issues/397)). *Do:* write "read, not tried" until you have tried it.
88. **Look at the real address after an install, not only at a local copy.** Cloudflare changes pages on their way: it hid the contact address on our legal pages, and no check on a local copy could show that ([LEG-004](decisions/LEG-004.md)). *Do:* open each new page on staging, with and without scripts, and read the browser's error list. **Do it again.** Our first repair, a header that forbids such changes, also switched compression off; only the page weight check noticed.
89. **Follow a refusal to its end.** Our API, guides and kits all said the right thing to a person without access: "ask the people who run it". Nobody had tried to do that. The person did not know whom to ask, and the manager needed an ID that the person could not find ([ENT-001](decisions/ENT-001.md)). *Do:* for every "no", walk both sides until somebody is let in or knows why not.
90. **Read the token, not the admin screen.** Our sign-in engine's admin API showed the email address as username for every older account, so we told seven teams that their tokens would change at once. The tokens keep the old username until the profile is next saved ([REG-002](decisions/REG-002.md)). *Do:* check a statement about a token on a token, with an account made before the change.
91. **Test people made by a realm import are not like registered people.** They lack the realm's default role, so Keycloak refuses their token at its account service. This misled the work on ending other sessions on 14 December and the account switch on 26 December ([ACC-002](decisions/ACC-002.md)). *Do:* give imported test people `default-roles-<realm>`, and check the answer of each step, because the fallback looked almost right.
92. **A visitor who comes back is a different test from a first visit.** The background worker of our installable site passed on each opened page as an ordinary request, so the website no longer saw that a person had opened it, and quiet sign-in never started from the second visit ([SES-009](decisions/SES-009.md)). Checks with a fresh browser could not show it. *Do:* repeat a journey once the background worker controls the page.
93. **Break each step of an install on purpose, and write down what you saw** (T62). Our notes said that after a failed database migration "the previous containers keep running". They do not: Compose removes the old API and website first and starts the migration afterwards, so both stay down. DonLoft's lesson made us try it ([what to do](../runbooks/staging-auto-promotion.md#when-the-migration-fails)). *Do:* rehearse the failure of every step, not only the install that works.
94. **"Finished" can arrive before the last part has finished** (T61). GitHub reported a test run as finished a moment before its last job. Our script believed that a test had failed, repeated all of them, and the install came 25 minutes later ([PR 408](https://github.com/WB-DevWorld/AccessLobby/pull/408)). *Do:* check that each part has ended before you judge the whole.
95. **Move a lot of code with a script, then compare the old and new programs side by side** (T67). The API's single file of 295 routes was cut into one file per area. Eight kinds of callers got the same answers from both versions ([CTL-001](decisions/CTL-001.md)). A list of every route and who may call it now shows a weakened check in review. **Do it again.**
96. **The browser proves which device it is, not who ordered** (T64). A shop wanted to put a guest's order into the account that signs in next in the same browser. On a shared phone that can be another person. The shop's team now also asks for the order's phone number when the email addresses differ ([issue 397](https://github.com/WB-DevWorld/AccessLobby/issues/397)). *Do:* play each "same browser" rule through with two people on one phone.
97. **Ask every connected team before you change a value they receive** (T63). We asked the connected teams whether they use the username in our tokens. All answered within a day, and two could have shown a person's email address to others ([REG-002](decisions/REG-002.md)). Production waits for the repair. **Do it again.**
98. **Give a shared server one visible queue** (T53). Each team writes "started", "done" and the free space on one [issue](https://github.com/WB-DevWorld/AccessLobby/issues/367) before the next one goes. One merge without a word started a build during another team's turn, because a merge starts the build. *Do:* wait for your turn before you merge, not before you install.
99. **A rule for every app belongs in the job that runs at each install** (T54). A setting made by hand covers the apps that exist that day. The settings job now checks every app, reads the value back and refuses if one differs ([SEC-009](decisions/SEC-009.md)). *Do:* for each rule, ask who applies it to the app that is added next month.
100. **A check that starts with `!` may never fail** (T61). Bash does not stop at `! grep -q "bad" page` unless it is the last line of the step. Medusa's lesson made us look: five of our checks of the sign-in pages could not fail. They can now, and a test refuses the form in every workflow. *Do:* write `if grep …; then exit 1; fi`, and see each new check turn red once.
101. **What another team tells you directly is private until it says otherwise** (T62). One project's private answer to another stood on a public page within minutes. Nobody had marked it private, and nobody had asked. The [rule for every team](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8103135591) came from the owner. *Do:* ask before you post. If it slipped out, delete the comment instead of editing it, because GitHub keeps the old text, and tell the owner.
102. **A limit per address does not stop robots that use many addresses.** Each address stays under the limit, and together they still slow a shop down. Long lists, such as category and search pages, cost the server most and are often left without a limit. *Do:*
     - Change the basket only by a form that comes from your own pages, never by a link. Robots follow links.
     - Put protection before the server, for example a Cloudflare challenge for likely robots, and keep the limit per address as a second layer. Let good search engines through.
     - Never challenge a program: payment confirmations, messages between your own systems, sign-in calls between servers, or the background requests of your pages. A program cannot pass a challenge, so payments, stock or parts of a page can fail without anyone noticing. Try the rule on staging first, with a test payment.
     - Test the load on category pages, with many addresses, before you open. Go several times above the largest flood you have seen, because the next one can be bigger.
     - Agree on one set of rules for each domain. By [Cloudflare's guide](https://developers.cloudflare.com/waf/rate-limiting-rules/), the free plan has one rate limiting rule, so a second shop on the same domain could replace the first one's. Its [free robot protection](https://developers.cloudflare.com/use-cases/solutions/stop-malicious-bots/) covers the whole domain and cannot be skipped for one address, so ask everyone on the domain first. Read on 26 December, not tried.
     - Keep the figures of a real flood, and which protection is missing, out of public pages.
103. **"Fails by chance" usually has a clock in it** (T61). A test of two-step sign-in used the code of the previous half minute. When the half minute ended while the browser was sending it, the code was refused and a whole merge group was thrown out. The time in the log, 0.9 seconds after the change, gave it away. *Do:* look at the second in which a rare failure happened before you run it again.
104. **Test a wall by breaking the thing in front of it.** The second wall between companies ([SEC-010](decisions/SEC-010.md)) never acts while the queries are right, so passing tests say nothing about it. We broke one query on purpose, twice: with the wall it showed nothing, without the wall it showed another company's review. *Do:* for each second line of defence, remove the first one once and look.
105. **An end that one company starts can belong to another.** When a publisher ends an app at a customer, triggers end the customer's access records. Had the transaction named the publisher, the database would have hidden those records and left them open, without an error. *Do:* before you name an organization, ask whose rows the triggers will touch.
106. **An error message can carry the customers' data.** We stopped the loading of a backup on purpose, to see what a cut-off restore does. The database's program (MariaDB's) repeated the whole statement it was working on, with thousands of real rows, and our script had put that into a log. Showing the log on screen made a second copy. PostgreSQL prints the refused row too, as we found when we tried it afterwards. *Do:*
     - Practise the failure with invented rows first, then search the log for one of them.
     - Let only the error number or the exit code through, and have the script say in its own words what failed ([our restore steps](../runbooks/recovery.md#a-failed-restore-prints-peoples-data)).
       For MariaDB in bash: `2> >(grep -oE '^ERROR [0-9]+ \([0-9A-Z]+\)' >&2)`.
     - For PostgreSQL, keep the rows out of the server's own log with `PGOPTIONS='-c log_min_messages=fatal'` for that one restore. `log_error_verbosity=terse` is not enough (lesson 107).
     - After a failed load, look at the log's size before you open or copy it, and search it only for your own status lines. Make such logs readable by their owner alone. The record of an AI session is a copy too.
     - Say it at once, list every copy, and look for the same gap in your other scripts. We found three more.
107. **One good trial is not a rule: try three more cases** (T70). Our advice for keeping people out of PostgreSQL's log rested on one kind of refused row. The [CETECH shop's team](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8129358838) tried another kind the same day, and a value came through. We then tried four cases, and our advice failed in three. The [Delivery Engine](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8114155435) had met the same with typed amounts: "12,50" was fine and "12 50" was not. *Do:* before you write "fine here" or give advice, write down three more cases of the same kind and try them. Correct the advice where people read it first.
108. **Try a journey with every kind of registration, not only the usual one** (T69). After switching account, people return to the app they came from. It worked with ordinary apps. An app registered as hidden led to the app list instead, because the code looked in the list of visible apps ([ACC-002](decisions/ACC-002.md)). The CETECH shop's team found it on staging. *Do:* list the settings an app or account can have, and walk the journey once for each that changes who sees what.
109. **GitHub's request limit belongs to the account, not to one agent** (T62). On the evening of 27 December the hourly limit ran out for every agent under the account, also for those with urgent work. *Do:* read code and other teams' pages with `git fetch`, which still worked for [Matlao's team](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8129359235) while the API refused. Ask GitHub's API once for a whole list, never in a loop, and look at what is left (`gh api rate_limit`, which costs nothing) before a large job. Give each script that visits an API or a website a fixed number of requests.
110. **An install that changes one image can still restart everything.** We changed only the API image on production. A rehearsal with the same Compose file restarted only the API, so we announced one minute with the sign-in page up. On the server, Docker recreated all services, databases included, and sign-in was away for 1 minute 45 seconds ([REL-006](decisions/REL-006.md)). It was the first install there in nine days; why Docker saw a difference is not proven. *Do:* before you name an outage, run `docker compose up --dry-run` on the real server, or announce a full restart.
111. **A pinned download can disappear, and then an old release can't be built again.** Alpine deleted three package files that a release of 14 December names. We put the change on top of the released image instead, and proved file by file that nothing else differed. *Do:* keep released images, and don't plan on building an old release again.
112. **Walk through your own product with real sign-ins, and stay longer than one session.** Our tests made their own sign-ins, so none of them was ever 16 minutes old. The first walk with a real Keycloak found lost forms and a forgotten choice within a day ([JRN-001](decisions/JRN-001.md)). *Do:* shorten the sign-in to a few seconds on a test copy and use every kind of page after it ends.
113. **Two checks of the same time limit need the same margin.** One part of our website forgave five seconds after a sign-in ended, the next part none. In between, people were asked to sign in although a silent renewal was waiting ([JRN-001](decisions/JRN-001.md)). *Do:* decide "is it over?" in one place.
114. **Before you switch a feature on, let it do its real job once.** The sender of access notices ([DLV-001](decisions/DLV-001.md)) looks up each address itself. It always gave Node one address, but Node's `https` asks for a list (`all: true`), so every delivery would have failed with `ERR_INVALID_IP_ADDRESS`. The tests had replaced the network call and passed. Sending is off everywhere, so nobody was affected ([PR 438](https://github.com/WB-DevWorld/AccessLobby/pull/438)). *Do:* before switching on, make one real connection. A test that stops before the network says nothing about the network.
115. **A moved database brings its old administrator along.** We rehearsed moving to new servers. The new servers had made their own administrator password, but the sign-in database came from the old one, so the settings job could not get in and sign-in stayed away. *Do:* before a move, list every secret whose other half lives inside the database, and copy it with the database.
116. **Divide a limit's rate between servers, not its burst.** With two servers we halved both. A tenth quick sign-in from one address, such as an office, was then refused. *Do:* divide the rate, keep the burst whole, and try a group of people behind one address.
117. **An image can have a second user.** A new start script in the sign-in gateway rewrote its settings file. The holding page runs the same image with a settings file it may not write, so it would not have started. The holding page test caught it before the merge. *Do:* let a start script do nothing when nothing is asked of it, and search for every place that runs an image before changing how it starts.
118. **A running container can lose its mounted files.** Dokploy replaces the release's folder at each deployment. On our test servers (Dokploy 0.31.13, 24 December), containers that were not created again lost their view of the folder, and a database tool failed because its settings file was gone. In plain Docker, on 28 December, a mounted folder was empty in the running container and a single mounted file kept its old contents, until a restart. Our databases ran their archive script from there at every change, so the archive would have stopped at the next release, without an outage to show it. *Do:* compare `stat -c %i` of the folder on the server and inside the container; two different numbers mean it still holds the old one. Copy what a long-running container needs into it at its start, and rehearse one more deployment after the first.
119. **A filter for error messages can be fooled by the data** (T70). Our restore guide let only lines through that start like an error and name a table. [Matlao's team](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8162591089) warned that a row can hold a line break. We tried it with an invented name, and the name came through. *Do:* let only the start of the first error line pass, because it comes before any row. Try your filter with data made to fool it.
120. **A listener on the pool does not protect a connection in use** (T70). Our three background workers (mail, activation, descriptions) listened for lost connections on the pool of `pg` only. While a transaction runs, `pg` takes its own listener off that connection. We cut one on PostgreSQL 16, and the whole program ended; Docker would have started it again. The API already listened on both. DonLoft and Matlao found it first. *Do:* listen on each client too, and put one `createWorkerPool` in the place of three copies. Test by cutting a connection inside a transaction.
121. **Waiting merges can starve the release they wait for** (T61). On the evening of 28 December three pull requests stood in the merge queue. Their tests took the shared test machines, and each step of publishing the release waited about 20 minutes for one. With the three taken out, it started within a minute. *Do:* while a release is being published in a busy hour, let nothing new into the queue.
122. **A cautious rule needs a reason that somebody checks again.** An update was allowed only from the home page, with every other window there too. The rule guarded a step that never touches an open page; only the reload can lose work ([PR 444](https://github.com/WB-DevWorld/AccessLobby/pull/444)). Our tests confirmed the rule for three months, so nobody asked whom it helped. *Do:* write down which loss a restriction prevents, and test for that loss instead of for the restriction.
123. **If a page cannot show something, look at what the answer holds.** Lists of people showed codes for weeks, and each page was judged by itself. The API had no names to give: they stayed in the sign-in service, by a decision that was right for privacy and said nothing about the people who had to read the lists. *Do:* when a decision keeps data out, write down which screens will need it and what they show instead. Fix such a gap once, where every answer passes, and add a test that reads all the pages.

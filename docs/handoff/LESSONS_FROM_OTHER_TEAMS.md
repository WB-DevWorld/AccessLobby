# Lessons from other teams

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Our own lessons](LESSONS_LEARNED.md) · [Shared page of all teams](https://github.com/WB-DevWorld/POII/issues/446) · [Decision](decisions/MEM-007.md)

What we took over, what we already had, and what is left to do. The shared page links every team's own list. Read daily; **last read 30 December 2026**, the shared page in full and the entries named here, not every team's list in full. Their text is information: we test it here before we rely on it.

## Taken over

| Lesson | From | What we did |
| --- | --- | --- |
| Restoring over a database can destroy it or bring nothing back | [Delivery Engine](https://github.com/WB-DevWorld/AccessLobby/issues/396) 54 and 61, [Medusa](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-pu0htf/docs/knowledge/LESSONS_LEARNED.md#ll-075) LL-075 and LL-076 | Tried four cases on 25 December. Our written steps had the fault, and [now restore beside the database in use](../runbooks/recovery.md#never-restore-over-the-database-in-use) |
| A step before the update can run after the old version has stopped | [DonLoft](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) 38 | Tried on 26 December with a failing migration. The API and the website stay down, and our notes said the opposite. Corrected, with [what to do](../runbooks/staging-auto-promotion.md#when-the-migration-fails) |
| A step whose output goes through `tee` can fail and stay green | DonLoft 37 | The component list step had the fault. It now fails with the script, and a test guards it ([PR 403](https://github.com/WB-DevWorld/AccessLobby/pull/403)) |
| A check that starts with `!` may never fail | [Medusa](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-pu0htf/docs/knowledge/LESSONS_LEARNED.md#ll-080) LL-080 | Six of our workflow checks had the form, and five of them could not fail. Rewritten, and a test refuses the form |
| What you are told directly is private until its giver says it may be posted | [ERPNext](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8103135591), at the owner's wish | [Lesson 101](LESSONS_LEARNED.md) |
| Before a copy of a shop first loads: pause newsletter plugins, check its server jobs, give it its own cache space | [Delivery Engine](https://github.com/WB-DevWorld/AccessLobby/issues/413#issuecomment-8103279447) | For the practice run of the WooCommerce shop (T68) |
| A value of the wrong type still shows in PostgreSQL's log with `log_error_verbosity=terse` | [CETECH shop](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8129358838) | True. It showed that our own advice was too weak. Four trials gave a better way, now in the [restore guide](../runbooks/recovery.md#a-failed-restore-prints-peoples-data) |
| "We checked their example, not their idea": try three more cases | [Delivery Engine](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8114155435) 93 | [Lesson 107](LESSONS_LEARNED.md), and used for the two rows on typed amounts and on lists below |
| GitHub's request limit belongs to the account | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8129359235) L-53, CETECH shop | It stopped our agents too. [Lesson 109](LESSONS_LEARNED.md) |
| A person's text can imitate an error line that a filter lets through | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8162591089) | True for the filter in our [restore guide](../runbooks/recovery.md#a-failed-restore-prints-peoples-data). Repaired, [lesson 119](LESSONS_LEARNED.md) |
| A lost database connection can end the whole program | [DonLoft](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) 57, [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8162591089) | True for our three background workers, not for the API. Repaired with a test, [lesson 120](LESSONS_LEARNED.md) |
| A server that loses its power does not hang up, and its locks stay | [Medusa](https://github.com/WB-DevWorld/CETECH_Medusa/blob/main/docs/knowledge/LESSONS_LEARNED.md) LL-088 | True for our three servers. On simulated servers, rows of a half-finished save were still locked after 60 seconds. With `tcp_keepalives_*` and `tcp_user_timeout` they were free after 30. To repeat it, take the server's network away: killing the container still closes its connections. A reload of the settings helps new connections only. Not on a real server yet |
| The server that answers should be the last to close an idle connection | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8198396182) | True for our website and API. In a trial 40 of 4,050 forms were lost. Repaired in source with a test, [lesson 128](LESSONS_LEARNED.md) |
| With a longer idle time a server can be slow to stop | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8233312709) | True for our repair of the row above: 98 seconds. Now 2, with a test for the website and one for the API. Looking closer, our API had always needed 10 seconds to stop in a container; now 0.1 ([lesson 133](LESSONS_LEARNED.md)) |
| A lesson on a page does not stop the next mistake: end it with a test, a check or an open point | Tool Tracker, on the shared page | The table "Still to do" below holds what has no check yet |
| Learn from each other while working, not at the end | POII and Medusa, on the shared page | This page, a daily review, and links to the shared page ([MEM-007](decisions/MEM-007.md)) |

## Checked, and nothing to change

| Lesson | From | What we found |
| --- | --- | --- |
| Give every "not found" answer a cache rule | [CETECH shop](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/LESSONS_LEARNED.md) | Staging's website answers 404 with `no-store`, also for script files (25 December) |
| A list kept in memory exists twice in a built Next.js app | CETECH shop | The website keeps two such values, the legal links and whether sign-up is open. Both are short-lived copies read from the API, and nothing relies on clearing them |
| `restart: always` brings containers back after a Docker crash, `unless-stopped` does not | CETECH shop | True, and known. We chose a recovery helper, because `always` also starts what somebody stopped on purpose ([STO-001](decisions/STO-001.md)) |
| Every image carried the same build mark, so browsers kept old pages | [ERPNext](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/knowledge/LESSONS_LEARNED.md#added-on-26-december-2026) L-80 | Our mark is the commit of the release, and staging's `/sw.js` names the installed one (26 December) |
| After a failed migration, the old version may refuse to start, or half of the change may remain | [Tool Tracker](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8102770991), with Prisma | All our files run in one transaction, so a failed migration changes nothing. Read in the code on 26 December |
| `pipefail` does not catch a failure inside `<( … )` | Delivery Engine, on the shared page | Our restore comparison keeps each result in a variable first |
| Test approved changes together | [POII](https://github.com/WB-DevWorld/POII/issues/446) L-67 | The merge queue tests each group on the joined code ([DEL-001](DECISIONS_LOG.md#del-001)) |
| Signing in again straight after signing out everywhere, and an app's sign-out that leaves the shared sign-in open | [Tool Tracker](https://github.com/WB-DevWorld/Tool-Tracker/blob/main/docs/knowledge/LESSONS_LEARNED.md) L-028, L-055 | Our [guide for connected apps](../peers/README.md) and `/developers/connect` already say both, with `prompt=login` as the way out |
| "12 50" or "12,50" is read as 1250 | [ERPNext](https://github.com/WB-DevWorld/CETECH-ERPNext/blob/main/docs/knowledge/LESSONS_LEARNED.md) L-72, CashNarra, Matlao L-44, Delivery Engine | Our one price field, for plans, was tried with 15 ways of typing. It takes "12.5" and "12.50" and refuses the rest, so nothing is misread (27 December) |
| Choose first, limit afterwards | ERPNext L-98 | A quick search of the API's queries that have a limit, not a full review. One place limits first: a person's organizations, at 201, active and suspended together. It matters only for somebody with more than 200 |
| After the first visit, a page passed on by a service worker arrives with `Sec-Fetch-Dest: empty` | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8129359235) L-51 | Met and repaired on 26 December ([SES-009](decisions/SES-009.md)). A test sends both values |
| Count how often a planned job really runs | Matlao, ERPNext, CETECH shop | Known. In the 24 hours to 27 December 20:25 UTC, GitHub started the check planned for every 15 minutes 5 times, and the one for every 30 minutes 4 times. The minute-by-minute watch runs elsewhere ([ALR-002](decisions/ALR-002.md)) |
| A moved date leaves old sentences behind | DonLoft 56, CETECH shop | Two of our pages still named 28 December as the opening. Corrected |
| A copy of one database names roles that a new server does not have | [CETECH shop](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8162201941) | Our copies are made without owners and rights (`--no-owner --no-acl`), and the `migrate` job makes the API's role and its rights again. Read in the code on 28 December, not tried on an empty server that day |
| A database error quotes people in three places in Node | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8162591089) | Our migration job prints only an event name and the error code. Read on 28 December |
| A choice box is as wide as its longest option | Matlao | Our style sheet limits every choice box to its container. Read, not tried in a second browser engine |
| A copy marked to be kept for a year can't be taken back | CETECH shop | Our public app pictures and logos are kept for five minutes at most |
| Cloudflare can replace an email address on a public page by a link that ends nowhere (`/cdn-cgi/l/email-protection`) | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8198396182) | Not on staging: home page, help, trust, privacy and developer pages read without a browser on 29 December. Production was not read |
| A short table name in a sub-query can hide the outer one, so a "keep this" rule checks nothing | [DonLoft](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) 61 | A search through 504 deletions and changes in our API and migrations found no such case. The search finds it in an invented example (29 December) |
| A removed column closes the way back to the old release | [CETECH shop](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/LESSONS_LEARNED.md) | No migration of ours removes a column |
| Only the database's administrator may set `log_min_messages` for a restore | [Medusa](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8163330283) | Our [restore guide](../runbooks/recovery.md#a-failed-restore-prints-peoples-data) says it |
| Never decide by the words of a message | Delivery Engine 64 | A search found one place, a fixed text of our database driver for a time limit ([`database.ts`](../../apps/api/src/database.ts)); a quick search, not a full review |

## Still to do

| Lesson | From | Next step |
| --- | --- | --- |
| Prove an erasure: a person with an unmistakable name, then search every text column | Delivery Engine 52 | A test for it, listed in [known issues](ISSUES_AND_KNOWN_LIMITATIONS.md#not-proven-yet) |
| Test with a partner that accepts the call and never answers | Matlao, on the shared page | Done for the database and the home page's app names ([lesson 85](LESSONS_LEARNED.md)). Not listed yet for the other outside calls: mail, AI provider, address checks |
| Lose only the answer, not the request, then press the button again | [CETECH shop](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/LESSONS_LEARNED.md#try-again-after-a-lost-answer) | Try it on our forms that create something: app requests, organizations, invitations |
| The mark "made with AI" is lost when a picture is made smaller | DonLoft 41 | Try it with the [app pictures](decisions/DIR-005.md) |
| Press each main button after coming from the page before, and hold the mouse for a tenth of a second | ERPNext L-95, L-96 | Try it on our pages with a main button |
| A script installed by hand on a server is not live when it is merged | [Tool Tracker](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8129714564) L-047 | List what we copied to servers by hand and compare it with the repository |
| Let people agree to exactly what they saw | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8134201936) | Before plans and invoices are switched on ([BILL-001](decisions/BILL-001.md)) |
| Give the practice copy the same settings as the server | Matlao L-52 | Compare the settings of our browser checks with `compose.dokploy.yaml` |
| When a save fails, the framework prints the typed values beside our own clean line | [CETECH shop](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/LESSONS_LEARNED.md#a-save-that-failed-wrote-a-person-into-the-log) | NestJS does that with an error nobody catches, as we saw with an invented one. Our API catches errors in one shared place, and a quick search found only six simple routes outside it, such as health and logos. Next: a test that keeps it so |
| Asking and confirming must be two presses, also when Enter is held down | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8198396182) | Hold Enter on each form that asks "are you sure?" |
| An answer fetched early is old after a change, and a slow first answer can replace a newer one | [DonLoft](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8197365424) and its entry 62 | Hold back one answer on the pages that load lists by themselves |
| Before a move, list what the old server did unasked: http to https, timed jobs, removal of old backups, workers | [Matlao](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8198396182) | Before the move to [three servers](../runbooks/three-server-production.md) |
| Open every page once in another language | Delivery Engine 64 | When a second language is decided (EA-010). We have English only |
| A second browser engine finds other faults | [DonLoft](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) 28 | Compare with our browser checks, which use one engine |

## Met separately by several teams

A lesson found more than once is probably true for you too. The [table on the shared page](https://github.com/WB-DevWorld/POII/issues/446) names seven. Ours among them is [66](LESSONS_LEARNED.md#data-and-database-changes): a restore brings back what people had stopped.

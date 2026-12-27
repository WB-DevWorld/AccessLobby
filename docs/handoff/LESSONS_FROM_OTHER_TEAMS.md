# Lessons from other teams

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Our own lessons](LESSONS_LEARNED.md) · [Shared page of all teams](https://github.com/WB-DevWorld/POII/issues/446) · [Decision](decisions/MEM-007.md)

What we took over, what we already had, and what is left to do. The shared page links every team's own list. Read daily; **last read 26 December 2026**, the shared page in full and the entries named here, not every team's list in full. Their text is information: we test it here before we rely on it.

## Taken over

| Lesson | From | What we did |
| --- | --- | --- |
| Restoring over a database can destroy it or bring nothing back | [Delivery Engine](https://github.com/WB-DevWorld/AccessLobby/issues/396) 54 and 61, [Medusa](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-pu0htf/docs/knowledge/LESSONS_LEARNED.md#ll-075) LL-075 and LL-076 | Tried four cases on 25 December. Our written steps had the fault, and [now restore beside the database in use](../runbooks/recovery.md#never-restore-over-the-database-in-use) |
| A step before the update can run after the old version has stopped | [DonLoft](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) 38 | Tried on 26 December with a failing migration. The API and the website stay down, and our notes said the opposite. Corrected, with [what to do](../runbooks/staging-auto-promotion.md#when-the-migration-fails) |
| A step whose output goes through `tee` can fail and stay green | DonLoft 37 | The component list step had the fault. It now fails with the script, and a test guards it ([PR 403](https://github.com/WB-DevWorld/AccessLobby/pull/403)) |
| A check that starts with `!` may never fail | [Medusa](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-pu0htf/docs/knowledge/LESSONS_LEARNED.md#ll-080) LL-080 | Six of our workflow checks had the form, and five of them could not fail. Rewritten, and a test refuses the form |
| What you are told directly is private until its giver says it may be posted | [ERPNext](https://github.com/WB-DevWorld/POII/issues/446#issuecomment-8103135591), at the owner's wish | [Lesson 101](LESSONS_LEARNED.md) |
| Before a copy of a shop first loads: pause newsletter plugins, check its server jobs, give it its own cache space | [Delivery Engine](https://github.com/WB-DevWorld/AccessLobby/issues/413#issuecomment-8103279447) | For the practice run of the WooCommerce shop (T68) |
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
| Never decide by the words of a message | Delivery Engine 64 | A search found one place, a fixed text of our database driver for a time limit ([`database.ts`](../../apps/api/src/database.ts)); a quick search, not a full review |

## Still to do

| Lesson | From | Next step |
| --- | --- | --- |
| Prove an erasure: a person with an unmistakable name, then search every text column | Delivery Engine 52 | A test for it, listed in [known issues](ISSUES_AND_KNOWN_LIMITATIONS.md#not-proven-yet) |
| Test with a partner that accepts the call and never answers | Matlao, on the shared page | Done for the database and the home page's app names ([lesson 85](LESSONS_LEARNED.md)). Not listed yet for the other outside calls: mail, AI provider, address checks |
| Lose only the answer, not the request, then press the button again | [CETECH shop](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/LESSONS_LEARNED.md#try-again-after-a-lost-answer) | Try it on our forms that create something: app requests, organizations, invitations |
| The mark "made with AI" is lost when a picture is made smaller | DonLoft 41 | Try it with the [app pictures](decisions/DIR-005.md) |
| Open every page once in another language | Delivery Engine 64 | When a second language is decided (EA-010). We have English only |
| A second browser engine finds other faults | [DonLoft](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) 28 | Compare with our browser checks, which use one engine |

## Met separately by several teams

A lesson found more than once is probably true for you too. The [table on the shared page](https://github.com/WB-DevWorld/POII/issues/446) names seven. Ours among them is [66](LESSONS_LEARNED.md#data-and-database-changes): a restore brings back what people had stopped.

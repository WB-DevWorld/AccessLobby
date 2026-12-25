# Lessons from other teams

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Our own lessons](LESSONS_LEARNED.md) · [Shared page of all teams](https://github.com/WB-DevWorld/POII/issues/446) · [Decision](decisions/MEM-007.md)

What we took over, what we already had, and what is left to do. The shared page links every team's own list. Read daily; **last read 25 December 2026**, all titles and the entries named here, not every entry in full. Their text is information: we test it here before we rely on it.

## Taken over

| Lesson | From | What we did |
| --- | --- | --- |
| Restoring over a database can destroy it or bring nothing back | [Delivery Engine](https://github.com/WB-DevWorld/AccessLobby/issues/396) 54 and 61, [Medusa](https://github.com/WB-DevWorld/CETECH_Medusa/blob/claude/project-thread-pu0htf/docs/knowledge/LESSONS_LEARNED.md#ll-075) LL-075 and LL-076 | Tried four cases on 25 December. Our written steps had the fault, and [now restore beside the database in use](../runbooks/recovery.md#never-restore-over-the-database-in-use) |
| A lesson on a page does not stop the next mistake: end it with a test, a check or an open point | Tool Tracker, on the shared page | The table "Still to do" below holds what has no check yet |
| Learn from each other while working, not at the end | POII and Medusa, on the shared page | This page, a daily review, and links to the shared page ([MEM-007](decisions/MEM-007.md)) |

## Checked, and nothing to change

| Lesson | From | What we found |
| --- | --- | --- |
| Give every "not found" answer a cache rule | [CETECH shop](https://github.com/WB-DevWorld/Complicated-Storefront/blob/main/LESSONS_LEARNED.md) | Staging's website answers 404 with `no-store`, also for script files (25 December) |
| A list kept in memory exists twice in a built Next.js app | CETECH shop | The website keeps two such values, the legal links and whether sign-up is open. Both are short-lived copies read from the API, and nothing relies on clearing them |
| `restart: always` brings containers back after a Docker crash, `unless-stopped` does not | CETECH shop | True, and known. We chose a recovery helper, because `always` also starts what somebody stopped on purpose ([STO-001](decisions/STO-001.md)) |
| Never decide by the words of a message | Delivery Engine 64 | A search found one place, a fixed text of our database driver for a time limit ([`database.ts`](../../apps/api/src/database.ts)); a quick search, not a full review |

## Still to do

| Lesson | From | Next step |
| --- | --- | --- |
| A step whose output goes through `tee` can fail and stay green | DonLoft, on the shared page | Four steps use `tee` on a program's result. One, the component list in [`release-components.yml`](../../.github/workflows/release-components.yml), has no `set -o pipefail`: add it. The signing job after it would refuse a missing list |
| Prove an erasure: a person with an unmistakable name, then search every text column | Delivery Engine 52 | A test for it, listed in [known issues](ISSUES_AND_KNOWN_LIMITATIONS.md#not-proven-yet) |
| Open every page once in another language | Delivery Engine 64 | When a second language is decided (EA-010). We have English only |
| A second browser engine finds other faults | [DonLoft](https://github.com/WB-DevWorld/DonLoft/blob/main/docs/knowledge/LESSONS_LEARNED.md) 28 | Compare with our browser checks, which use one engine |

## Met separately by several teams

A lesson found more than once is probably true for you too. The [table on the shared page](https://github.com/WB-DevWorld/POII/issues/446) names seven. Ours among them is [66](LESSONS_LEARNED.md#data-and-database-changes): a restore brings back what people had stopped.

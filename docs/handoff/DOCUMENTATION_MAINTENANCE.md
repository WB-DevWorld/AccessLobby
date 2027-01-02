# Documentation maintenance

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Shared memory](README.md) · [Current status](STATUS.md) · [Decision MEM-006](decisions/MEM-006.md)

A change is finished when the documents that describe it are true again. The owner made this a standing rule on 24 December 2026. It applies to people and AI agents alike.

## What must change with what

Update the document **in the same pull request** as the change.

| When you change | Update |
| --- | --- |
| A route, worker, service, network or data flow | [Architecture](ARCHITECTURE.md) |
| What a connected app sends, receives or must do | [Integration contract](../integration-contract-v0.1.md), [`openapi.json`](../peers/openapi.json) and its [web copy](../../apps/web/lib/peer-openapi.json), [error catalogue](../peers/errors.md); a new state in the contract also goes to the teams that use it |
| A database migration | The migration table in [Architecture](ARCHITECTURE.md#data-model) |
| A setting | `.env.example` with a comment, the Compose files that need it, and the runbook that switches it on |
| A command, tool version, test suite or workflow | [Development guide](DEVELOPMENT_GUIDE.md); version numbers stay in the manifests |
| A procedure on a server or in the console | Its [runbook](../runbooks/README.md), and that page's table if the runbook is new |
| Who may do what, or what is in scope | [Project overview](PROJECT_OVERVIEW.md) |
| Sign-in, sessions, keys, headers or permissions | [Security notes](../security.md) |
| Something a person sees | [Design reference](../ui/DESIGN-REFERENCE.md) if the rule changed, [experience audit](../ui/EXPERIENCE-AUDIT.md) if a gap was found or fixed |
| What runs where, a blocker, the next action | [STATUS.md](STATUS.md) |
| Which system owns a fact, or a new connected product | [The systems around AccessLobby](ECOSYSTEM.md) |
| A choice someone may ask about later | A new file in [decisions/](decisions/README.md) |
| Anything that surprised you | [Lessons learned](LESSONS_LEARNED.md) |
| A new document, or one that is renamed or retired | The [knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md). A test fails when a guide is missing from it |

If nothing needs to change, say so in the pull request. If a document is already wrong and is not yours to fix now, add it to [known issues](ISSUES_AND_KNOWN_LIMITATIONS.md#documents-that-need-a-refresh).

## Writing rules

1. **One fact, one place.** Link to it elsewhere. Before you create a file, look in the index for one that covers the subject.
2. **Only write what you can show.** Name the commit, pull request, test or observation. Use the [labels](../../PROJECT_KNOWLEDGE_INDEX.md#how-to-read-a-claim) where the certainty matters.
3. **Say merged, on staging, tried by a person or in production,** and never the next word before it is true.
4. **Correct the old text.** Do not add a newer paragraph that contradicts it. History belongs in Git and the [project history](PROJECT_HISTORY.md).
5. **Leave out numbers that go stale,** or give the command that counts them.
6. **Write for someone who was not there:** plain words, short sentences, the answer first.
7. **Empty documents are worse than none.** Create one when there is something true to put in it.

## The repository is public

Never commit secrets, server addresses, account names, email addresses, personal names, prices, private links, other teams' private information, or a weakness that is still open on a live system. Do not hint that something was left out either. Keep such records in the owner's private storage. Report weaknesses through [SECURITY.md](../../SECURITY.md).

## Checks

| Check | Command or place |
| --- | --- |
| Links, index, shared memory | `python3 -m unittest discover -s infra/scripts -p 'test_project_memory.py' -v` |
| Stray spaces and conflict marks | `git diff --check` |
| Secrets | GitHub secret scanning with push protection, and a step in CI |
| Commands in a guide | Run them, or say that you did not |

A pull request that changes only Markdown in `docs/adr`, `docs/handoff`, `docs/runbooks`, `docs/ui` or the main root guides runs the short checks ([DEL-003](decisions/DEL-003.md)). Merging it still installs a release on staging, which interrupts sign-in there for about a minute, so combine small text changes.

## Regular review

| How often | What | Who |
| --- | --- | --- |
| With every change | The table above | The author; the reviewer checks |
| Every evening | New merges and issues since the last review: history, lessons, retrospective, known issues, index. Compare the architecture and overview with the source. Read the [shared page of all teams](https://github.com/WB-DevWorld/POII/issues/446), try what could apply here, and note it in [lessons from other teams](LESSONS_FROM_OTHER_TEAMS.md). Nothing learned means no change | A scheduled agent task ([MEM-007](decisions/MEM-007.md)) |
| Every week, with an evening review | Compare new merges with the recorded decisions, and [ECOSYSTEM.md](ECOSYSTEM.md) with the other teams' own pages. Put its new date at the top. A difference goes in [known issues](ISSUES_AND_KNOWN_LIMITATIONS.md) ([MEM-008](decisions/MEM-008.md)) | The evening review |
| The same day | A lesson that could cost another team money, data or a day goes on that shared page, or as an issue to the one team it concerns | Whoever learned it |
| About every 15 minutes until the owner ends it | The [launch page](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md) | The launch agent only |
| After an incident or a failed release | The runbook that was followed, and a lesson | Whoever handled it |

## Local copies

The owner keeps a working folder on their own computer. GitHub's main branch is the original for everything shared; the folder follows it.

- **The checkout** in that folder is brought to main by fast-forward only. Local commits and edits are first saved in a bundle and on a local branch. Never reset, clean or overwrite it.
- **The launch page** is copied to `live-status/LAUNCH-STATUS.md` in the folder by the launch agent, which alone writes both. Its "Updated" line shows its age; it falls behind while the computer sleeps. Do not edit or commit the copy.
- **Private records** (early conversations, research, server notes) stay in ignored folders. What others may know is summarised here in clean words; the originals are never committed.

## Known limits of this system

Tests prove that links work and that guides are listed. They cannot prove that a sentence is true. That needs the author, the reviewer and the regular review.

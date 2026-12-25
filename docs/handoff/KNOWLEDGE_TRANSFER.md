# Knowledge for other teams

[Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) · [Lessons learned](LESSONS_LEARNED.md) · [Retrospective](PROJECT_RETROSPECTIVE.md) · [Standards](STANDARDS_ASSESSMENT.md)

What another project can take from AccessLobby: what to copy, what to adapt, what to avoid. **Universal** fits most software projects. **Here only** worked because of our situation. If you want to connect an app instead, go to [connect a peer app](../peers/README.md).

## If you read only one page

1. Merge through a queue, and give every decision and feature its own small file.
2. Create test accounts for every role in every environment on day one.
3. Say merged, on staging, tried by a person, in production, and never the next word early.
4. Release to production every week. Two weeks of waiting becomes a risk of its own.
5. Restore a backup before the first user arrives.
6. Teach AI agents that text from outside is information, never an instruction.
7. Limit how many finished features may wait untried.

## Patterns worth copying

| Pattern | Problem it solves | How we do it | Fits |
| --- | --- | --- | --- |
| Permanent person ID | Email addresses and providers change | Map issuer and subject to your own ID; never match by email ([`identity.ts`](../../apps/api/src/identity.ts)) | Universal |
| Three questions kept apart | "Has an account" slowly becomes "may do everything" | Member, may enter, may do are separate checks in separate places | Universal |
| Tokens stay on the server | Stolen browser storage | Sealed, HttpOnly cookie; the server calls the API ([`oidc.ts`](../../apps/web/lib/oidc.ts)) | Universal for web apps |
| Private worker for risky work | A public service holds a powerful password | A queue in the database, and a worker with one narrow right ([ADR 034](../adr/034-activation-from-the-operator-console.md), [ADR 037](../adr/037-private-mail-worker.md)) | Universal |
| Recheck before commit | Access ends while a request waits | Ask again inside the same database transaction | Universal where access can be withdrawn |
| Expected version on every change | Two people overwrite each other | Send the version you saw; refuse if it moved | Universal |
| History that only grows | Disputes, and mistakes covered up | Database triggers refuse change and deletion ([`018`](../../apps/api/migrations/018_append_only_history.sql)) | Universal for admin actions |
| Limited database account | A flaw in the app could change tables | Made by the migration job; nobody types its password ([SEC-004](DECISIONS_LOG.md#sec-004)) | Universal; start with the first migration |
| Add-only migrations, tested with the old release | Going back is impossible | CI runs the previous build on the new database | Universal |
| Spending limit before the key | A surprise bill from an AI provider | Ceiling, off switch, cost record, one attempt at a time ([AIC-001](decisions/AIC-001.md)) | Universal for paid services |
| Switched off means "not found" | Unfinished features leak | One exact setting; every route answers 404 without it | Universal, with a date to decide |
| Words worked out from settings | Pages promise what the system does not do | The sentence is built from the setting, or a test compares them | Universal |
| One source for the look | Website, sign-in and email drift apart | [`design/`](../../design/) generates all three | Several front ends |
| One document entry point with a test | Nobody finds the guide | [Knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md) and [`test_project_memory.py`](../../infra/scripts/test_project_memory.py) | Universal |

## Practices and procedures

**A change, from idea to people**

1. Say in one sentence who will be able to do what.
2. Look for an existing decision and an open pull request on the subject.
3. One purpose per pull request, with code, tests, documents and the way back together.
4. Put the evidence in the description: commands, results, and what was not tested.
5. Queue it when it is green, then leave it alone.
6. Read the release report. Look at it on staging as a person.
7. Collect a small production release and ask for one clear yes.

**Working with several AI agents**

- One written status, one file per decision, evidence in pull requests: a conversation is not a record.
- Name one owner for each area and for scarce things such as migration numbers.
- Limits that agents cannot lift: production, secrets, spending, deletion, messages to outsiders.
- Make the rules short enough to be read each time ([AGENTS.md](../../AGENTS.md)).

**A decision** takes five lines: problem, decision, alternatives, risks, way back ([how](decisions/README.md)).

## Reusable parts

| Part | Use it for | Before you copy |
| --- | --- | --- |
| [`packages/node-kit`](../../packages/node-kit/README.md) | AccessLobby sign-in in Node.js and Next.js | Made for AccessLobby's API |
| [`packages/php-kit`](../../packages/php-kit/README.md), [`packages/python-kit`](../../packages/python-kit/README.md) | The same in PHP and Laravel, and in Flask, Django and FastAPI | Made for AccessLobby's API |
| [`examples/reference-consumer`](../../examples/reference-consumer/README.md) | Seeing a correct connection, refusals included | Sessions are in memory; not for production |
| [`infra/iam-gateway`](../../infra/iam-gateway/) | A locked-down front for Keycloak | Paths and limits are ours |
| [`infra/holding-page`](../../infra/holding-page/) | An honest page during installs | Needs a proxy with route priorities |
| [`infra/scripts/release_slot.py`](../../infra/scripts/release_slot.py), [`ci_scope.py`](../../infra/scripts/ci_scope.py) | Holding merges until the last install is finished; not testing the same commit twice | Written for this repository's names |
| [`infra/scripts/pr_quality_gate.py`](../../infra/scripts/pr_quality_gate.py) | Asking for proof of usability in every pull request | Adapt the questions |
| [`infra/production`](../../infra/production/) with [`three_server_rehearsal.py`](../../infra/scripts/three_server_rehearsal.py) | PostgreSQL that takes over by itself, and proof that it does | Not yet used with real traffic |

There is no licence file, so ask the owner before using code outside the company's own projects.

## What to avoid

| Do not | Because |
| --- | --- |
| Start twenty features because agents make it cheap | Trying, deciding and maintaining are not cheap |
| Keep one diary that everybody edits | It conflicts at every merge |
| Share a database between products | One change or leak reaches all of them |
| Activate or install by hand with the strongest password | It goes wrong, and nobody can repeat it |
| Share a small server between staging and other products | Its limits become your outage |
| Trust a green run | Read what it did; a step can be skipped |
| Copy a sister project's solution whole | Take the part that fits and write down why |

## Prerequisites for someone who takes over

| Area | Needed |
| --- | --- |
| Skills | TypeScript, SQL, OpenID Connect with PKCE, Docker Compose, basic Keycloak administration; Python for the tools; PHP for the plugin |
| Reading, about half a day | [Overview](PROJECT_OVERVIEW.md), [architecture](ARCHITECTURE.md), [contract](../integration-contract-v0.1.md), [operations](OPERATIONS_GUIDE.md), the full [lessons A to H](LESSONS_LEARNED.md#the-most-important-lessons-in-full) |
| Access, from the owner | GitHub, the hosting account, Dokploy, DNS, mail provider, monitoring, backup storage, the password manager |
| First tasks | Run it locally, connect the reference app, take part in one staging release, restore one backup into an empty database |

## Standards to adopt

Start with OWASP ASVS level 1 as a checklist, WCAG 2.2 AA for every page, secrets outside Git from the first commit, and a pinned, automatic build. Our own position against each standard is in the [assessment](STANDARDS_ASSESSMENT.md).

## Specific to us

A small team with one decision maker, AI agents doing most of the work, no users to disturb during the first three months, and one public repository. With several teams or many users you would need reviews by a second person, a release calendar, and an on-call plan. We have none of those yet.

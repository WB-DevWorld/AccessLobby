# Project knowledge index

**The entry point to everything AccessLobby knows about itself.** Find your question, open one document. This page holds links, not facts: the linked document is the only place where a fact is kept.

- **Working on the project?** Read [AGENTS.md](AGENTS.md), then [STATUS.md](docs/handoff/STATUS.md), then come back here.
- **Changing something?** [DOCUMENTATION_MAINTENANCE.md](docs/handoff/DOCUMENTATION_MAINTENANCE.md) says which document must change with it.
- **From another team?** Start with [connect an app](docs/peers/README.md) or [knowledge for other teams](docs/handoff/KNOWLEDGE_TRANSFER.md).

## Start here, by role

| You are | Read, in this order |
| --- | --- |
| New to the project | [README](README.md), [project overview](docs/handoff/PROJECT_OVERVIEW.md), [architecture](docs/handoff/ARCHITECTURE.md), [status](docs/handoff/STATUS.md) |
| A developer | [Development guide](docs/handoff/DEVELOPMENT_GUIDE.md), [contributing](CONTRIBUTING.md), [architecture](docs/handoff/ARCHITECTURE.md), [integration contract](docs/integration-contract-v0.1.md) |
| An AI agent | [AGENTS.md](AGENTS.md), [STATUS.md](docs/handoff/STATUS.md), [task guide](docs/handoff/AI_HANDOFF_INSTRUCTIONS.md) |
| An operator | [Daily guide](docs/runbooks/accesslobby-operator-daily-guide.md), [runbooks by job](docs/runbooks/README.md) |
| A team connecting an app | [Peer quick start](docs/peers/README.md), [onboarding](docs/consumer-onboarding.md), [error catalogue](docs/peers/errors.md), [Node.js kit](packages/node-kit/README.md), [PHP and Laravel kit](packages/php-kit/README.md), [Python kit](packages/python-kit/README.md), [WordPress plugin](integrations/wordpress/README.md) |
| Deciding on the product | [Status](docs/handoff/STATUS.md), [recommendations](docs/handoff/NEXT_STEPS.md), [known issues](docs/handoff/ISSUES_AND_KNOWN_LIMITATIONS.md), [retrospective](docs/handoff/PROJECT_RETROSPECTIVE.md) |

## The project

| Question | Document |
| --- | --- |
| What is it, for whom, what is in and out of scope? | [Project overview](docs/handoff/PROJECT_OVERVIEW.md) |
| What may never change without the owner? | [Product boundaries](PROJECT-CONSTITUTION.md), [who owns which data](OWNERSHIP.md), [owner decisions and authority](SOURCE-OF-TRUTH.md) |
| What runs where, what is in progress, what waits on whom? | [STATUS.md](docs/handoff/STATUS.md); the shops' opening has a [live page](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md) refreshed about every 15 minutes ([copy of 23 December](docs/handoff/LAUNCH-STATUS.md)) |
| Which systems surround it, who owns which fact, and what wins when they disagree? | [The systems around AccessLobby](docs/handoff/ECOSYSTEM.md) |
| Why does it exist, and why these early choices? | [Origins and early choices](docs/handoff/PROJECT_ORIGINS.md) |
| What happened since September 2026? | [Project history](docs/handoff/PROJECT_HISTORY.md) |
| What is planned? | [Next steps](docs/handoff/NEXT_STEPS.md), [open issues](https://github.com/WB-DevWorld/AccessLobby/issues) |
| What is broken, risky or owed? | [Known issues, debt, limits and risks](docs/handoff/ISSUES_AND_KNOWN_LIMITATIONS.md), [experience findings](docs/ui/EXPERIENCE-AUDIT.md) |
| What was released? | [Merged pull requests](https://github.com/WB-DevWorld/AccessLobby/pulls?q=is%3Apr+is%3Amerged) are the change log. A staging release is a tag `accesslobby-staging-<commit>`; live versions are in [STATUS.md](docs/handoff/STATUS.md) |

## Technical

| Question | Document |
| --- | --- |
| How do the parts fit together? Data, routes, workers, flows | [Architecture](docs/handoff/ARCHITECTURE.md) |
| What does a connected app send and receive? | [Integration contract](docs/integration-contract-v0.1.md), [OpenAPI file](docs/peers/openapi.json) |
| Why was it built this way? | [Architecture decision records](docs/adr/), [decisions, one file each](docs/handoff/decisions/README.md), [decisions up to 22 December](docs/handoff/DECISIONS_LOG.md) |
| How do accounts, roles and organizations work? | [Account actors and workflows](docs/account-types-and-workflows.md) |
| How does a person join two accounts, and what must be ready before it opens? | [Account merge](docs/runbooks/account-merge.md) |
| Why is an organization frozen, and how does it get going again? | [No second owner](docs/runbooks/second-owner-freeze.md) |
| Which old records are removed, when, and how do I count or stop that? | [Finished records](docs/runbooks/finished-records.md) |
| What does this word mean? | [Glossary](docs/handoff/GLOSSARY.md) |
| How should it look and behave? | [Design reference](docs/ui/DESIGN-REFERENCE.md), [completion review](docs/ui/COMPLETION-REVIEW.md), [showing people by name](docs/standards/SHOWING-PEOPLE.md), [installable app standard](docs/standards/PWA.md), [UI pack](docs/ui/00-UI-IMPLEMENTATION-README.md) |

## Development

| Question | Document |
| --- | --- |
| How do I install, run, test and debug it? | [Development guide](docs/handoff/DEVELOPMENT_GUIDE.md) |
| What do our tests prove, and which do I write? | [Testing strategy](docs/handoff/TESTING_STRATEGY.md) |
| How do I propose a change? | [Contributing](CONTRIBUTING.md), [pull request template](.github/pull_request_template.md) |
| How do dependencies get updated? | [Dependency updates](docs/runbooks/dependency-updates.md) |
| Which components are inside a release? | [Release components](docs/runbooks/release-components.md) |
| How do I handle several checkouts on one computer? | [Workspace guide](WORKSPACE-GUIDE.md) |

## Security, privacy and operation

| Question | Document |
| --- | --- |
| How do I report a weakness? | [Security policy](SECURITY.md) |
| Which security rules does the code follow? | [Security notes](docs/security.md) |
| What do people agree to, and what do we keep? | [Legal drafts](docs/legal/README.md), [their pages on the website](docs/handoff/decisions/LEG-004.md), [privacy and consent rules](docs/handoff/decisions/PRV-001.md) |
| How is it run day to day, and what if it breaks? | [Operations guide](docs/handoff/OPERATIONS_GUIDE.md) |
| What must be true before launch, who answers people, and what do we do in an outage? | [Launch day and support](docs/runbooks/launch-and-support.md) (proposed) |
| How is it installed and released? | [Deployment](docs/runbooks/deployment.md), [automatic staging](docs/runbooks/staging-auto-promotion.md), [go-live and production](docs/runbooks/go-live-accesslobby-com.md), [three servers](docs/runbooks/three-server-production.md) |
| How are whole journeys tested with real sign-ins? | [Signed-in journeys](docs/runbooks/signed-in-journeys.md) |
| How is it watched? | [Uptime, alerts and the sign-in journey](docs/runbooks/public-uptime.md), [public status page](docs/runbooks/status-page.md) |
| How do public pages stay fast, and which Cloudflare rule keeps them? | [Public page cache](docs/runbooks/public-page-cache.md) (not switched on yet) |
| How is it backed up and restored? | [Recovery](docs/runbooks/recovery.md), [backup and monitoring jobs](docs/runbooks/production-operations.md) |
| How do teams share the staging server's disk and Docker? | [Storage and Docker on shared staging](docs/runbooks/storage-lifecycle.md) |
| Every other procedure | [Runbooks by job](docs/runbooks/README.md) |

## Knowledge

| Question | Document |
| --- | --- |
| What did we learn? | [Lessons learned](docs/handoff/LESSONS_LEARNED.md) |
| What did we take over from other teams, and where do all teams share news? | [Lessons from other teams](docs/handoff/LESSONS_FROM_OTHER_TEAMS.md), [shared page](https://github.com/WB-DevWorld/POII/issues/446) |
| What would we do differently? | [Retrospective](docs/handoff/PROJECT_RETROSPECTIVE.md) |
| What can another team reuse, adopt or avoid? | [Knowledge for other teams](docs/handoff/KNOWLEDGE_TRANSFER.md) |
| How do we compare with recognised standards? | [Standards assessment](docs/handoff/STANDARDS_ASSESSMENT.md) |
| How do we keep all this true? | [Documentation maintenance](docs/handoff/DOCUMENTATION_MAINTENANCE.md) |
| How do agents and sessions hand over? | [Project map and working agreement](docs/handoff/README.md) |

## Archives: evidence, not instructions

Do not follow these as current. They show what was true on their date.

| Archive | Covers |
| --- | --- |
| [Execution ledger](CURRENT-WORK.md), [implementation status](docs/handoff/IMPLEMENTATION_STATUS.md) | Work up to 22 December 2026 |
| [Live environment facts](LIVE-ENVIRONMENT-FACTS.md) | Hosting observations of September 2026 |
| [First version](docs/MVP-0.md), [MVP reconciliation](docs/ACCESSLOBBY-MVP-RECONCILIATION.md), [state audit](docs/ACCESSLOBBY-CURRENT-STATE-AUDIT.md), [roadmap status](docs/ACCESSLOBBY-BROADER-ROADMAP-STATUS.md), [account audit](docs/account-architecture-audit.md), [account lifecycle](docs/ACCOUNT-LIFECYCLE-STAGING.md) | September 2026 |
| [Delivery rounds](docs/OPERATOR-DELIVERY-ROUNDS.md), [production readiness mission](docs/production-readiness/README.md), [WordPress candidates](docs/wordpress-candidate-comparison.md), [outside-app proposal](docs/external-app-contract-decision.md) | November and December 2026 |
| [Test evidence](docs/qa/), [release records](docs/releases/), [old runbooks](docs/history/) | By date and commit |

## How to read a claim

| Label | Meaning |
| --- | --- |
| **VERIFIED** | Seen directly in the source, a test run or the running system, with date and scope |
| **HISTORICAL** | Taken from an earlier record or a report by someone else, not checked again. Older pages say LEDGER or ATTRIBUTED |
| **INFERRED** | A conclusion from evidence, not stated anywhere |
| **RECOMMENDED** | Advice, not a decision |
| **UNKNOWN** | Nobody has established it |

The repository is public. Secrets, server addresses, personal names, business terms and unfixed weaknesses are kept in private records, and no page here names them.

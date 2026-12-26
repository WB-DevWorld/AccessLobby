# AccessLobby project memory

**Start at [AGENTS.md](../../AGENTS.md), then read [STATUS.md](STATUS.md).** This file is the project map and working agreement. Decisions are in [decisions/](decisions/README.md), one file each, and up to 22 December 2026 in the [decisions log](DECISIONS_LOG.md); evidence for each change is in its pull request. All of it lives in [WB-DevWorld/AccessLobby](https://github.com/WB-DevWorld/AccessLobby). The former [implementation status](IMPLEMENTATION_STATUS.md) and [execution ledger](../../CURRENT-WORK.md) are archives frozen on 22 December 2026 ([MEM-002](DECISIONS_LOG.md#mem-002)).

To find any document, use the [knowledge index](../../PROJECT_KNOWLEDGE_INDEX.md); to keep them true, follow [documentation maintenance](DOCUMENTATION_MAINTENANCE.md).

For what runs where today, what is in progress and the next action, read [STATUS.md](STATUS.md); this file does not repeat it. Other teams: AccessLobby's part in the 28 December 2026 shop opening is in the [launch status](https://github.com/WB-DevWorld/AccessLobby/blob/claude/project-thread-2wrvl3/docs/handoff/LAUNCH-STATUS.md). All agents use this one folder. A handoff confers no permission to operate infrastructure.

## MANDATORY INSTRUCTIONS FOR THE NEXT AI AGENT

Copy this block into a new session if the tool does not discover repository instructions automatically. Include this block or a revision-specific link to it in every handoff.

> Continue working on AccessLobby in WB-DevWorld/AccessLobby. Read the root AGENTS.md, then docs/handoff/STATUS.md, before any task, including delegated work. Search docs/handoff/decisions/ and docs/handoff/DECISIONS_LOG.md for the areas you touch. Never rely on chat history alone.
>
> Follow SESSION START. Check the branch, open pull requests, actual source and evidence. Preserve previous decisions and do not repeat accepted work. Respect the current request and existing access boundaries. If told only to continue, take the next action in STATUS.md after verifying it is still open.
>
> Put evidence in the pull request description as you work, add each significant decision as its own file in docs/handoff/decisions/, and update STATUS.md in the same pull request when what it says changes. Follow SESSION END before stopping.
>
> If you lack current files, obtain the latest revision first. If you cannot write, disclose the limitation and return a complete patch against that revision, marked unapplied. Never say repository memory was updated without checking the files.

## SESSION START

1. **Identify the workspace.** Open the root instructions and read `STATUS.md`. With only a connector, resolve the requested branch to a commit and read files at that same commit. Check whether an open PR contains newer unmerged work on the same area. Confirm the repository name before fetching.
2. **Inspect without disturbing other work.** Run the following from a clone. Use the equivalent repository, commit, diff and PR views when Git is unavailable.

   ```sh
   git rev-parse --show-toplevel
   git status --short --branch
   git worktree list
   git log -1 --format='%H %T %cI %s'
   git diff --stat
   git diff --cached --stat
   git fetch origin main
   git rev-parse origin/main
   git log --oneline --left-right origin/main...HEAD -12
   git diff --stat origin/main...HEAD
   ```

3. **Resolve differences.** Read the required project authorities below, relevant scoped instructions, issue, PR, tests and source. Check the latest CI attempt and tested commit. For environment work, check the protected operator return, selected images, installed pins, migrations and live observations through the authorized route. A connector cannot see uncommitted workstation work. Preserve other branches, worktrees and untracked changes. Never reset or switch a shared checkout to make it match the document.
4. **Select work.** Match the user's request to `STATUS.md`. With an open-ended “continue”, take the first still-open action that is in scope. Check for an active owner or duplicate PR and use an isolated branch. State the intended outcome, verification and stop condition. Ask only for a missing fact, decision or permission that affects the work. Continue independent tasks where possible.

A stale export is a lead. Compare its base, branch, paths and changes to the latest checkout. If a required file is absent, check the current default branch and handoff PR before reconstructing it. Obtain the missing files before assuming their contents. Log a discrepancy as **SOURCE EXPECTATION / LIVE FACT / CONFLICT / RESOLUTION**, with dates, evidence and any unresolved owner decision.

## What the product does

AccessLobby provides shared human sign-in and a stable person identity to independent applications. A person should be able to move between permitted apps, manage account security, switch personal or organization context and understand their access. Operators need private, accountable controls for people, applications and recovery. The current product boundary covers first-party use. External publishers and new trust domains have separate privacy and admission gates.

A client starts OIDC Authorization Code with PKCE S256, state and nonce. After the callback, the backend validates the tokens and calls `GET /v1/me`. The API verifies issuer, signatures, audience, client, time and active status, then resolves the issuer/subject pair to a person UUID. Admission is checked separately. The peer maps to its own local account and authorizes each resource. A context selection or matching email can never establish permission.

## Architecture and code map

| Layer | Where to start | Responsibility and constraints |
| --- | --- | --- |
| Workspace | [package scripts](../../package.json), [workspace](../../pnpm-workspace.yaml), [lockfile](../../pnpm-lock.yaml) | Node 24, pnpm 11.19.0, TypeScript, Python 3, Docker Compose. Verify pins in the checkout before installing. |
| Web and PWA | [manifest](../../apps/web/package.json), [routes](../../apps/web/app/), [OIDC](../../apps/web/lib/oidc.ts), [session receipts](../../apps/web/lib/session-receipt.ts), [worker](../../apps/web/lib/pwa-worker.ts) | Next.js 16 and React 19. Server-side authentication, encrypted HttpOnly sessions, personal and organization workspaces, apps, recovery and [administrator UI](../../apps/web/app/admin/). Never cache private authority for offline use. |
| Identity API | [manifest](../../apps/api/package.json), [entry](../../apps/api/src/main.ts), [controllers](../../apps/api/src/controllers/), [token verification](../../apps/api/src/auth.ts), [person mapping](../../apps/api/src/identity.ts), [request checks](../../apps/api/src/request-authentication.ts) | NestJS 12, JOSE and direct PostgreSQL access via `pg`. Validate identity and current authority at use, including after awaited work. [Configuration](../../apps/api/src/config.ts) and [request budgets](../runbooks/request-budgets.md) affect failure behavior. |
| Accounts and operators | [organizations](../../apps/api/src/organizations.ts), [applications](../../apps/api/src/applications.ts), [entry grants](../../apps/api/src/application-grants.ts), [operators](../../apps/api/src/operators.ts), [worker](../../apps/api/src/activation-worker.ts), [always-on activation service](../../apps/api/src/activation-service.ts) | Keep membership, admission, operator grants and resource permissions distinct. Review and private activation are separate. Queued jobs run in the private `activation-worker` service with its own narrow IAM account ([ADR 034](../adr/034-activation-from-the-operator-console.md)); never give the public API an IAM credential. Inspect prior job state before retry. |
| Data and IAM | [SQL](../../apps/api/migrations/), [migration runner](../../apps/api/src/migration-runner.ts), [Keycloak](../../infra/keycloak/), [gateway](../../infra/iam-gateway/), [private IAM](../../infra/private-iam/) | PostgreSQL 17 with separate IAM and identity databases and credentials. Keycloak supplies credentials, challenges and sessions. Preserve the public issuer and restricted gateway. Source pins can differ from the installed engine. |
| Consumers | [Node.js and Next.js kit](../../packages/node-kit/README.md), [PHP and Laravel kit](../../packages/php-kit/README.md), [Python kit](../../packages/python-kit/README.md), [reference service](../../examples/reference-consumer/README.md), [Enben Notes](../runbooks/enben-notes-staging.md), [WordPress](../../integrations/wordpress/README.md), [session API](../../apps/api/src/peer-sessions.ts) | Independent deployments, local mappings and logout semantics. The PHP connector has its own build and tests. Session checks cover participating clients only. |
| Delivery | [CI](../../.github/workflows/ci.yml), [workflows](../../.github/workflows/), [operations](../../infra/operations/), [staging Compose](../../compose.dokploy.yaml), [production baseline](../../infra/compose.production.yaml) | GitHub Actions, digest-pinned GHCR artifacts, Dokploy and private operator checks. Published bytes, installed bytes and accepted journeys need distinct evidence. |

## Supporting guides

Read these as needed **after** `AGENTS.md` and `STATUS.md`. Keep decisions in the log and live status in `STATUS.md`. When implementation changes affect one of these maps, correct the map in the same review.

| Need | Reference |
| --- | --- |
| Purpose, scope, actors, stack versions and product boundaries | [Project overview](PROJECT_OVERVIEW.md) |
| Repository paths, request flow, API, migrations and deployment boundaries | [Architecture](ARCHITECTURE.md) |
| Local startup, build, tests, diagnostics and release procedures | [Development guide](DEVELOPMENT_GUIDE.md) |
| Known issues, technical debt, outstanding verification and earlier findings | [Issues and known limitations](ISSUES_AND_KNOWN_LIMITATIONS.md) |
| Recommendations, task dependencies and proof required | [Next steps](NEXT_STEPS.md) |
| Which files to inspect for a given task, and how to work well here | [AI task guide](AI_HANDOFF_INSTRUCTIONS.md) |
| What was built since September 2026, task by task, and why | [Project history](PROJECT_HISTORY.md) |
| What we would do differently, and what to keep | [Retrospective](PROJECT_RETROSPECTIVE.md) |
| Practical lessons from each task | [Lessons learned](LESSONS_LEARNED.md) |
| Why the product exists, early choices, engines compared, agreed principles | [Origins](PROJECT_ORIGINS.md) |
| Running it: watching, incidents, backup, disaster recovery | [Operations guide](OPERATIONS_GUIDE.md) |
| What each kind of test proves, and which to write | [Testing strategy](TESTING_STRATEGY.md) |
| Position against OWASP, ISO, WCAG and other standards | [Standards assessment](STANDARDS_ASSESSMENT.md) |
| What another team can reuse, adopt or avoid | [Knowledge for other teams](KNOWLEDGE_TRANSFER.md) |
| Meaning of words | [Glossary](GLOSSARY.md) |
| Multiple local worktrees, generated files and private archives | [Workspace guide](../../WORKSPACE-GUIDE.md) |

Use **VERIFIED** for a direct observation with its exact scope, **LEDGER** for dated evidence recorded elsewhere, **ATTRIBUTED** for an operator or agent report and **UNKNOWN** for missing proof. Never promote a report to direct observation by copying it. Keep the date and reference with the claim.

## Where to find authoritative detail

| Question | Records to read |
| --- | --- |
| What governs a change? | [Constitution](../../PROJECT-CONSTITUTION.md), [owner intent and corrections](../../SOURCE-OF-TRUTH.md), [ownership](../../OWNERSHIP.md), [integration contract](../integration-contract-v0.1.md). Read them before changing identity, data or contracts; the archived [execution ledger](../../CURRENT-WORK.md) holds evidence up to 22 December 2026. |
| Why is it built this way? | [Decisions](decisions/README.md) and the [earlier log](DECISIONS_LOG.md), [full ADRs](../adr/), [roadmap](../ACCESSLOBBY-BROADER-ROADMAP-STATUS.md), [MVP reconciliation](../ACCESSLOBBY-MVP-RECONCILIATION.md), [account workflows](../account-types-and-workflows.md). Dated audits retain their original scope. |
| How do I develop and test? | [Local start](../../README.md#local-start), [contribution and verification](../../CONTRIBUTING.md), [security](../security.md), [UI pack](../ui/00-UI-IMPLEMENTATION-README.md), [design reference](../ui/DESIGN-REFERENCE.md), [experience audit and PR quality gate](../ui/EXPERIENCE-AUDIT.md), [completion review](../ui/COMPLETION-REVIEW.md), [PWA standard](../standards/PWA.md), [test evidence](../qa/). |
| What do people agree to, and where are the legal pages? | [Legal documents](../legal/README.md) (drafts awaiting legal review), operator setting at `/admin/legal`, public `GET /v1/legal-links`. |
| How do I integrate a client? | [Peer quick start](../peers/README.md), [peer moderation duties](../peers/moderation.md), [Onboarding](../consumer-onboarding.md), [staging acceptance](../runbooks/app-onboarding-staging-acceptance.md), [reference consumer](../runbooks/reference-consumer-staging.md), [WordPress consolidation](../runbooks/wordpress-consolidation-staging.md), [external decision](../external-app-contract-decision.md), [outside sign-in service](../runbooks/outside-sign-in.md). |
| Who administers what? | [Daily guide](../runbooks/accesslobby-operator-daily-guide.md), [console](../runbooks/operator-console.md), [activation](../runbooks/reviewed-activation-runner.md), [private IAM](../runbooks/private-iam-console.md), [MFA](../runbooks/privileged-mfa.md). |
| What can be released or recovered? | [Release checkpoint](../runbooks/release-checkpoint.md), [selections](../releases/), [staging](../runbooks/staging-delivery-workflow.md), [holding page](../runbooks/holding-page.md), [promotion](../runbooks/staging-auto-promotion.md), [go-live on accesslobby.com and production promotion](../runbooks/go-live-accesslobby-com.md), [IAM upgrade](../runbooks/iam-security-upgrade.md), [operations](../runbooks/production-operations.md), [recovery](../runbooks/recovery.md), [runbook directory](../runbooks/). |
| Where is mission progress recorded? | [Mission rules](../production-readiness/README.md), [canonical evidence branch](https://github.com/WB-DevWorld/AccessLobby/tree/evidence/production-readiness-20261129/docs/production-readiness), [historical work](../history/), [dated runtime facts](../../LIVE-ENVIRONMENT-FACTS.md). Read the dated ledger files on the evidence branch and reconcile protected returns. |

## Working agreement

- **One memory across tools.** ChatGPT uses the latest repository or verified files via a connector. Cursor edits the same tracked files. [Cursor](../../.cursor/rules/identity.mdc), [Claude](../../CLAUDE.md), [Copilot](../../.github/copilot-instructions.md) and [Gemini](../../GEMINI.md) delegate to [AGENTS.md](../../AGENTS.md). Scoped [UI rules](../../.cursor/rules/frontend.mdc) add checks. If a client ignores these files, supply the block above manually. Never create an independent status log for a tool.
- **Keep the roles clear.** This file explains stable knowledge and how to work. Update it for changes to architecture, scope, entry points or operating procedures. `STATUS.md` holds current state only: change it in the pull request that changes what it says, replacing rows rather than appending history, and keep it under 200 lines. Put execution evidence in the pull request description. Record decisions immediately, one file each in `decisions/`, retaining prior reasoning. Keep long technical rationale in ADRs.
- **Verify the layer you claim.** For local development use [local Compose](../../infra/compose.local.yaml) and isolated credentials. Run `pnpm install --frozen-lockfile`, relevant tests, `pnpm typecheck`, `pnpm test` and `pnpm build` for applicable application changes. Run the contributor guide's Python checks for operations. Include denials, failure paths and browser/device checks where relevant. Record exact results and omissions. Never infer production readiness from a green build.
- **Coordinate.** Each agent reads the same base, records changes against its branch and returns paths, checks and unresolved items. The integrator reconciles worker updates and conflicting rows against fresh Git and evidence before publishing one handoff. Keep both historical observations when scopes differ. Use a single writer for protected operations and the coordinator for the mission clock. No live action follows automatically from “continue”.
- **Protect private data.** Record a safe reference, outcome and scope. Keep secrets, private operator details, personal information, raw logs, backups, chats, source packs and generated realm files out of Git. Never copy a historical operator prompt as current permission.

## SESSION END

1. Save the bounded change. Inspect the full diff including untracked files, current base and concurrent edits. Preserve others' work. Compare documented outcomes with actual checks and state what was skipped or unavailable.
2. Complete the pull request description from the [template](../../.github/pull_request_template.md): exact commands and results, what was not verified, the remaining gate and the next step. Evidence that does not fit goes in workflow artifacts or `docs/qa/`, linked from the PR.
3. Update [STATUS.md](STATUS.md) in the same pull request if what runs where, a workstream, owner blockers or the next action changed, editing only that row or bullet. Add each significant decision as its own file in [decisions/](decisions/README.md); the [log](DECISIONS_LOG.md) takes no new entries. Update this file when the map or procedures changed.
4. Run `python3 -m unittest discover -s infra/scripts -p 'test_project_memory.py' -v` and `git diff --check`. Report local, pushed, open PR and merged states accurately.
5. Give a concise handoff: branch and SHA, PR, work done, proof, unverified work, blockers, next owner and exact first action. If access prevented an update, deliver the complete pending patch; an unapplied patch is an incomplete handoff.

[The automated check](../../infra/scripts/test_project_memory.py) protects discoverability and links in the existing fast Python suite. Reviewers still verify the evidence, accuracy, privacy and completeness of the update. A tool that cannot load repository instructions must be given the mandatory block explicitly.

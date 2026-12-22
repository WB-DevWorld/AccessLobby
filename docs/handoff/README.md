# AccessLobby project memory

**Start at [AGENTS.md](../../AGENTS.md).** This is file 1 of 3. Read [2 · Implementation status](IMPLEMENTATION_STATUS.md) and [3 · Decisions log](DECISIONS_LOG.md) next. All three are permanent, versioned files in [WB-DevWorld/AccessLobby](https://github.com/WB-DevWorld/AccessLobby). A new conversation starts here even if it has a previous handoff.

**Overall status · 11 December 2026** — The memory consolidation, IAM package refresh, browser verification repair and read-only qualification workflow are [on main](IMPLEMENTATION_STATUS.md#verified-merge-record). Controlled staging use was reported operational at `850c95a`. Automated staging promotion and production remain **NO_GO**. Read [the current checkpoint](IMPLEMENTATION_STATUS.md#session-checkpoint) for review, runtime and deployment evidence. For a staging check, compare [the current task](IMPLEMENTATION_STATUS.md#next-action) with the [private qualification runbook](../runbooks/staging-delivery-workflow.md#interpret-a-private-qualification). Publisher, enrolled configuration and running services require separate evidence. All agents use this one folder. A handoff confers no permission to operate infrastructure.

## MANDATORY INSTRUCTIONS FOR THE NEXT AI AGENT

Copy this block into a new session if the tool does not discover repository instructions automatically. Include this block or a revision-specific link to it in every handoff.

> Continue working on Eco AccessLobby Dev in WB-DevWorld/AccessLobby. This project has a permanent AI memory system. Locate and read the root AGENTS.md, then docs/handoff/README.md, docs/handoff/IMPLEMENTATION_STATUS.md and docs/handoff/DECISIONS_LOG.md in that order before any task. These are mandatory, including for delegated work. Use the same repository files across tools. Never rely on chat history alone.
>
> Follow SESSION START. Check the branch, actual source, evidence and outstanding tasks. Preserve previous decisions and do not repeat accepted work. Respect the current request and existing access boundaries. If told only to continue, start with the first unresolved step in the tracker after verifying it is still open.
>
> Maintain the files during work. Record changes of state and proof in the tracker, append every significant decision with its rationale and update the master file when knowledge changes. Follow SESSION END before stopping. Save and verify the actual updates, record remaining blockers, and give the next agent this protocol and one exact next task.
>
> If you lack current files, obtain the latest relevant revision or request it first. If you cannot write, disclose the limitation and return a complete patch or full updated files against that revision. Mark it unapplied. Never say repository memory was updated without checking the files.

## SESSION START

1. **Identify the workspace.** Open the root instructions and complete the three-file read. With only a connector, resolve the requested branch to a commit and read files at that same commit. Check whether a handoff branch or open PR contains newer unmerged work. Confirm the repository name before fetching.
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
4. **Select work.** Match the user's request to the tracker. With an open-ended “continue”, take the first still-open action that is in scope. Check for an active owner or duplicate PR and use an isolated branch. State the intended outcome, verification and stop condition. Ask only for a missing fact, decision or permission that affects the work. Continue independent tasks where possible.

A stale export is a lead. Compare its base, branch, paths and changes to the latest checkout. If a required file is absent, check the current default branch and handoff PR before reconstructing it. Obtain the missing files before assuming their contents. Log a discrepancy as **SOURCE EXPECTATION / LIVE FACT / CONFLICT / RESOLUTION**, with dates, evidence and any unresolved owner decision.

## What the product does

AccessLobby provides shared human sign-in and a stable person identity to independent applications. A person should be able to move between permitted apps, manage account security, switch personal or organization context and understand their access. Operators need private, accountable controls for people, applications and recovery. The current product boundary covers first-party use. External publishers and new trust domains have separate privacy and admission gates.

A client starts OIDC Authorization Code with PKCE S256, state and nonce. After the callback, the backend validates the tokens and calls `GET /v1/me`. The API verifies issuer, signatures, audience, client, time and active status, then resolves the issuer/subject pair to a person UUID. Admission is checked separately. The peer maps to its own local account and authorizes each resource. A context selection or matching email can never establish permission.

## Architecture and code map

| Layer | Where to start | Responsibility and constraints |
| --- | --- | --- |
| Workspace | [package scripts](../../package.json), [workspace](../../pnpm-workspace.yaml), [lockfile](../../pnpm-lock.yaml) | Node 24, pnpm 11.19.0, TypeScript, Python 3, Docker Compose. Verify pins in the checkout before installing. |
| Web and PWA | [manifest](../../apps/web/package.json), [routes](../../apps/web/app/), [OIDC](../../apps/web/lib/oidc.ts), [session receipts](../../apps/web/lib/session-receipt.ts), [worker](../../apps/web/lib/pwa-worker.ts) | Next.js 16 and React 19. Server-side authentication, encrypted HttpOnly sessions, personal and organization workspaces, apps, recovery and [administrator UI](../../apps/web/app/admin/). Never cache private authority for offline use. |
| Identity API | [manifest](../../apps/api/package.json), [entry and controllers](../../apps/api/src/main.ts), [token verification](../../apps/api/src/auth.ts), [person mapping](../../apps/api/src/identity.ts), [request checks](../../apps/api/src/request-authentication.ts) | NestJS 12, JOSE and direct PostgreSQL access via `pg`. Validate identity and current authority at use, including after awaited work. [Configuration](../../apps/api/src/config.ts) and [request budgets](../runbooks/request-budgets.md) affect failure behavior. |
| Accounts and operators | [organizations](../../apps/api/src/organizations.ts), [applications](../../apps/api/src/applications.ts), [entry grants](../../apps/api/src/application-grants.ts), [operators](../../apps/api/src/operators.ts), [worker](../../apps/api/src/activation-worker.ts), [always-on activation service](../../apps/api/src/activation-service.ts) | Keep membership, admission, operator grants and resource permissions distinct. Review and private activation are separate. Queued jobs run in the private `activation-worker` service with its own narrow IAM account ([ADR 034](../adr/034-activation-from-the-operator-console.md)); never give the public API an IAM credential. Inspect prior job state before retry. |
| Data and IAM | [SQL](../../apps/api/migrations/), [migration runner](../../apps/api/src/migration-runner.ts), [Keycloak](../../infra/keycloak/), [gateway](../../infra/iam-gateway/), [private IAM](../../infra/private-iam/) | PostgreSQL 17 with separate IAM and identity databases and credentials. Keycloak supplies credentials, challenges and sessions. Preserve the public issuer and restricted gateway. Source pins can differ from the installed engine. |
| Consumers | [reference service](../../examples/reference-consumer/README.md), [Enben Notes](../runbooks/enben-notes-staging.md), [WordPress](../../integrations/wordpress/README.md), [session API](../../apps/api/src/peer-sessions.ts) | Independent deployments, local mappings and logout semantics. The PHP connector has its own build and tests. Session checks cover participating clients only. |
| Delivery | [CI](../../.github/workflows/ci.yml), [workflows](../../.github/workflows/), [operations](../../infra/operations/), [staging Compose](../../compose.dokploy.yaml), [production baseline](../../infra/compose.production.yaml) | GitHub Actions, digest-pinned GHCR artifacts, Dokploy and private operator checks. Published bytes, installed bytes and accepted journeys need distinct evidence. |

## Supporting guides

Read these as needed **after** the three mandatory files. Keep decisions in the log and live status in the tracker. When implementation changes affect one of these maps, correct the map in the same review.

| Need | Reference |
| --- | --- |
| Purpose, scope, actors, stack versions and product boundaries | [Project overview](PROJECT_OVERVIEW.md) |
| Repository paths, request flow, API, migrations and deployment boundaries | [Architecture](ARCHITECTURE.md) |
| Local startup, build, tests, diagnostics and release procedures | [Development guide](DEVELOPMENT_GUIDE.md) |
| GitHub issues, outstanding verification, earlier failures and review findings | [Issues and known limitations](ISSUES_AND_KNOWN_LIMITATIONS.md) |
| Task dependencies, prior task IDs and proof required | [Next steps](NEXT_STEPS.md) |
| Which files to inspect for a given task | [AI task guide](AI_HANDOFF_INSTRUCTIONS.md) |
| Multiple local worktrees, generated files and private archives | [Workspace guide](../../WORKSPACE-GUIDE.md) |

Use **VERIFIED** for a direct observation with its exact scope, **LEDGER** for dated evidence recorded elsewhere, **ATTRIBUTED** for an operator or agent report and **UNKNOWN** for missing proof. Never promote a report to direct observation by copying it. Keep the date and reference with the claim.

## Where to find authoritative detail

| Question | Records to read |
| --- | --- |
| What governs a change? | [Constitution](../../PROJECT-CONSTITUTION.md), [owner intent and corrections](../../SOURCE-OF-TRUTH.md), [ownership](../../OWNERSHIP.md), [execution evidence](../../CURRENT-WORK.md), [integration contract](../integration-contract-v0.1.md). Read all five before editing. |
| Why is it built this way? | [Decisions](DECISIONS_LOG.md), [full ADRs](../adr/), [roadmap](../ACCESSLOBBY-BROADER-ROADMAP-STATUS.md), [MVP reconciliation](../ACCESSLOBBY-MVP-RECONCILIATION.md), [account workflows](../account-types-and-workflows.md). Dated audits retain their original scope. |
| How do I develop and test? | [Local start](../../README.md#local-start), [contribution and verification](../../CONTRIBUTING.md), [security](../security.md), [UI pack](../ui/00-UI-IMPLEMENTATION-README.md), [design reference](../ui/DESIGN-REFERENCE.md), [experience audit and PR quality gate](../ui/EXPERIENCE-AUDIT.md), [completion review](../ui/COMPLETION-REVIEW.md), [PWA standard](../standards/PWA.md), [test evidence](../qa/). |
| What do people agree to, and where are the legal pages? | [Legal documents](../legal/README.md) (drafts awaiting legal review), operator setting at `/admin/legal`, public `GET /v1/legal-links`. |
| How do I integrate a client? | [Peer quick start](../peers/README.md), [peer moderation duties](../peers/moderation.md), [Onboarding](../consumer-onboarding.md), [staging acceptance](../runbooks/app-onboarding-staging-acceptance.md), [reference consumer](../runbooks/reference-consumer-staging.md), [WordPress consolidation](../runbooks/wordpress-consolidation-staging.md), [external decision](../external-app-contract-decision.md). |
| Who administers what? | [Daily guide](../runbooks/accesslobby-operator-daily-guide.md), [console](../runbooks/operator-console.md), [activation](../runbooks/reviewed-activation-runner.md), [private IAM](../runbooks/private-iam-console.md), [MFA](../runbooks/privileged-mfa.md). |
| What can be released or recovered? | [Release checkpoint](../runbooks/release-checkpoint.md), [selections](../releases/), [staging](../runbooks/staging-delivery-workflow.md), [promotion](../runbooks/staging-auto-promotion.md), [go-live on accesslobby.com and production promotion](../runbooks/go-live-accesslobby-com.md), [IAM upgrade](../runbooks/iam-security-upgrade.md), [operations](../runbooks/production-operations.md), [recovery](../runbooks/recovery.md), [runbook directory](../runbooks/). |
| Where is mission progress recorded? | [Mission rules](../production-readiness/README.md), [canonical evidence branch](https://github.com/WB-DevWorld/AccessLobby/tree/evidence/production-readiness-20261129/docs/production-readiness), [historical work](../history/), [dated runtime facts](../../LIVE-ENVIRONMENT-FACTS.md). Read the dated ledger files on the evidence branch and reconcile protected returns. |

## Working agreement

- **One memory across tools.** ChatGPT uses the latest repository or verified files via a connector. Cursor edits the same tracked files. [Cursor](../../.cursor/rules/identity.mdc), [Claude](../../CLAUDE.md), [Copilot](../../.github/copilot-instructions.md) and [Gemini](../../GEMINI.md) delegate to [AGENTS.md](../../AGENTS.md). Scoped [UI rules](../../.cursor/rules/frontend.mdc) add checks. If a client ignores these files, supply the block above manually. Never create an independent status log for a tool.
- **Keep the roles clear.** This file explains stable knowledge and how to work. Update it for changes to architecture, scope, entry points, overall release posture or operating procedures. Update the tracker when work starts, changes state or stops. Append decisions immediately, retaining prior reasoning. Put detailed execution evidence in `CURRENT-WORK.md` and link it from the tracker. Keep long technical rationale in ADRs. The tracker summarizes the canonical release and mission records without replacing them.
- **Verify the layer you claim.** For local development use [local Compose](../../infra/compose.local.yaml) and isolated credentials. Run `pnpm install --frozen-lockfile`, relevant tests, `pnpm typecheck`, `pnpm test` and `pnpm build` for applicable application changes. Run the contributor guide's Python checks for operations. Include denials, failure paths and browser/device checks where relevant. Record exact results and omissions. Never infer production readiness from a green build.
- **Coordinate.** Each agent reads the same base, records changes against its branch and returns paths, checks and unresolved items. The integrator reconciles worker updates and conflicting rows against fresh Git and evidence before publishing one handoff. Keep both historical observations when scopes differ. Use a single writer for protected operations and the coordinator for the mission clock. No live action follows automatically from “continue”.
- **Protect private data.** Record a safe reference, outcome and scope. Keep secrets, private operator details, personal information, raw logs, backups, chats, source packs and generated realm files out of Git. Never copy a historical operator prompt as current permission.

## SESSION END

1. Save the bounded change. Inspect the full diff including untracked files, current base and concurrent edits. Preserve others' work. Compare documented outcomes with actual checks and state what was skipped or unavailable.
2. Update [implementation status](IMPLEMENTATION_STATUS.md) with the session checkpoint and the exact next action. Record accomplishments, evidence, unresolved failures and blockers even when the attempt failed. Link the precise work evidence in [CURRENT-WORK.md](../../CURRENT-WORK.md). A review-only result can record what was verified and what remains unchanged. If editing is prohibited, provide an unapplied patch.
3. Append significant decisions, alternatives and consequences to [the log](DECISIONS_LOG.md). Update this master file when applicable. Preserve prior evidence. For mission work return actual UTC intervals to the coordinator, close the shared checkpoint and reconcile outstanding intervals. Never invent a remaining allowance.
4. Re-read the files as a new agent. Run `python3 -m unittest discover -s infra/scripts -p 'test_project_memory.py' -v` and `git diff --check`. After staging only the intended paths, run `git diff --cached --check`. Check the [PR template](../../.github/pull_request_template.md), commit on a branch and verify the saved files at the published revision if authorized. Report local, pushed, open PR and merged states accurately. Use the tested base or code commit in the files and the resulting documentation commit in the handoff. No self-referential commit hash is required.
5. Give a concise handoff with the mandatory block or a pinned link, branch and SHA, PR, work done, proof, unverified work, blockers, next owner, exact first action and pass condition. If access prevented any update, identify the missing revision or deliver the complete pending patch. An unapplied patch is an incomplete handoff.

[The automated check](../../infra/scripts/test_project_memory.py) protects discoverability and links in the existing fast Python suite. Reviewers still verify the evidence, accuracy, privacy and completeness of the update. A tool that cannot load repository instructions must be given the mandatory block explicitly.

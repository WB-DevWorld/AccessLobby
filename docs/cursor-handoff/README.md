# AccessLobby handoff

This folder is the fresh-session entry point for AccessLobby. It was written on 11 December 2026 from the working tree of `feat/private-staging-qualification`, commit `135b6920e214aeb810758e6c24902f2a8c318036`. A new agent with only the repository should start here, then read the files below before changing product behavior.

AccessLobby is the identity boundary for shared human sign-in. Keycloak currently handles credentials, challenges, OIDC, and IAM sessions. AccessLobby stores a durable person UUID and the link from an issuer/subject pair to that UUID. Each application keeps its own users, sessions, and resource permissions. Email, phone, username, and the provider `sub` are not durable person IDs. Authentication does not grant application access.

## Purpose of this handoff

The package exists so a different agent can continue without this conversation. It records what was inspected, what is implemented, which decisions are standing, what is blocked, and how to work without breaking identity boundaries.

It does not authorize a deployment, a live mutation, a merge, or a production decision. Production remains **NO_GO**.

## Evidence labels

Use these labels in this package. Do not upgrade one to another without a new observation.

| Label | Meaning |
| --- | --- |
| VERIFIED | Observed in this audit on 11 December 2026: file contents, git commands, GitHub issue/PR queries, or the public HTTP checks named below. |
| LEDGER | Stated in a committed project document. Dated and scoped. Not re-executed here. |
| ATTRIBUTED | Stated by an owner report, another branch, or an unmerged pull request. Not independently re-proved here except where a cell says otherwise. |
| UNKNOWN | Not established. Do not fill the gap with a plausible story. |

When a document and the code disagree, the code and a fresh runtime observation win for behavior. Record the disagreement as **SOURCE EXPECTATION / LIVE FACT / CONFLICT / RESOLUTION** before changing product truth. That rule is in [SOURCE-OF-TRUTH.md](../../SOURCE-OF-TRUTH.md).

## Current project status

| Question | Status on 11 December 2026 |
| --- | --- |
| What is checked out? | VERIFIED. Branch `feat/private-staging-qualification`, HEAD `135b6920e214aeb810758e6c24902f2a8c318036`, message `Add a manual read-only staging qualification job.` It tracks `origin/feat/private-staging-qualification`. |
| How does it relate to GitHub `main`? | VERIFIED. `origin/main` is `850c95a1921ee88c6fe3f2d987130033a4fb1626` (`Make staging candidate selection and grant UI verification reliable (#138)`). This branch is 1 commit ahead of `origin/main` and 0 behind. Local branch `main` is `c4ade19` and is **307 commits behind** `origin/main`. Do not use local `main` as the product baseline. |
| What is the public API reporting? | VERIFIED. `GET https://api.accesslobby.realjanelove.com/health/live` and `GET /health/ready` returned HTTP 200 with `"version":"850c95a1921ee88c6fe3f2d987130033a4fb1626"`. `GET https://accesslobby.realjanelove.com/` returned HTTP 200. These checks do not prove image digests, migration checksums, IAM version, worker state, or any signed-in journey. |
| Is this checkout deployed? | No evidence in this audit. Public API version matches `origin/main`, not `135b692`. |
| Is production accepted? | No. [CURRENT-WORK.md](../../CURRENT-WORK.md), [the release checkpoint](../runbooks/release-checkpoint.md), and this audit all keep production **NO_GO**. |
| What blocks the checked-out pull request? | VERIFIED. [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139) is open and mergeable. CI run `48380096055` passed fast-checks, native PostgreSQL inspection, IAM smoke, private IAM console, and the Keycloak theme job. The job `Application and release tests` failed, and the aggregate `verify` check failed. The owned IAM package lock pins `libc6` and `libc-bin` at `2.39-0ubuntu8.12`. PR 140 attributes that failure to CVE-2026-136270 and fixed package `2.39-0ubuntu8.13`. This audit did not re-read the scanner log, so that CVE sentence stays ATTRIBUTED. |
| Is there another handoff already? | VERIFIED. [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140), branch `docs/shared-project-memory` at `7dd39ffb416a0066bbf978cca0bc044272af8c66`, adds a three-file memory protocol in this same folder. It is **not checked out here**. Its required image audit also failed. Reconcile before merging either documentation set. |

Older “current” statements are historical. [README.md](../../README.md) still says the current state is 2026-09-29. [LIVE-ENVIRONMENT-FACTS.md](../../LIVE-ENVIRONMENT-FACTS.md) stops at 2026-09-29 and still discusses source `936aae1`. [The release checkpoint](../runbooks/release-checkpoint.md) records a protected observation on 5 December 2026 at source `8f63578deb485a9457522f2b8ff0d4b89bb2c588`. The public API observed in this audit reports `850c95a`. Those are three different checkpoints. Do not collapse them.

## Read this package in order

1. This file.
2. [PROJECT_OVERVIEW.md](PROJECT_OVERVIEW.md) — purpose, users, scope, stack.
3. [ARCHITECTURE.md](ARCHITECTURE.md) — components, routes, data, and flows.
4. [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) — what exists, at which evidence layer.
5. [DECISIONS_LOG.md](DECISIONS_LOG.md) — standing decisions and what not to reopen casually.
6. [ISSUES_AND_KNOWN_LIMITATIONS.md](ISSUES_AND_KNOWN_LIMITATIONS.md) — blockers, debt, and doc drift.
7. [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md) — local setup, tests, and release rules. Procedures not run in this audit are marked untested.
8. [NEXT_STEPS.md](NEXT_STEPS.md) — ordered work and the first action.
9. [AI_HANDOFF_INSTRUCTIONS.md](AI_HANDOFF_INSTRUCTIONS.md) — how to change the system without repeating or breaking it, and how to keep this package current.

Also read, before any product edit: [AGENTS.md](../../AGENTS.md), [WORKSPACE-GUIDE.md](../../WORKSPACE-GUIDE.md), [PROJECT-CONSTITUTION.md](../../PROJECT-CONSTITUTION.md), [SOURCE-OF-TRUTH.md](../../SOURCE-OF-TRUTH.md), [OWNERSHIP.md](../../OWNERSHIP.md), [CURRENT-WORK.md](../../CURRENT-WORK.md), and [the integration contract](../integration-contract-v0.1.md).

## MANDATORY INSTRUCTIONS FOR THE NEXT AI AGENT

> Continue AccessLobby in `WB-DevWorld/AccessLobby`. This checkout is the only AccessLobby working tree. Read `AGENTS.md`, then `docs/cursor-handoff/README.md` and the rest of `docs/cursor-handoff/` in the order above, before any task. Also read `PROJECT-CONSTITUTION.md`, `SOURCE-OF-TRUTH.md`, `CURRENT-WORK.md`, and `docs/integration-contract-v0.1.md` before editing product code.
>
> Follow SESSION START. Check the branch, the diff, open pull requests 139 and 140, and whether the public API version is still `850c95a`. Preserve durable person IDs, peer-owned authorization, separate IAM and identity databases, and the production **NO_GO**. Do not repeat completed source work. Do not deploy, send mail, requeue activation, or change a live grant from a documentation session.
>
> If told only to continue, start with the first unresolved step in [NEXT_STEPS.md](NEXT_STEPS.md) after confirming it is still open. Update this package and `CURRENT-WORK.md` before stopping. Follow SESSION END.
>
> If these files are missing, look at `origin/main`, PR 139, and PR 140 before rewriting them. Never say the handoff was updated without checking the files on disk.

## SESSION START

1. Confirm the workspace is `AccessLobby-ui-cursor` and the remote is `https://github.com/WB-DevWorld/AccessLobby.git`. Do not open `C:\Users\Jane\Desktop\Learning 2026\AccessLobby`. [WORKSPACE-GUIDE.md](../../WORKSPACE-GUIDE.md) excludes that folder.
2. Run:

   ```sh
   git rev-parse --show-toplevel
   git status --short --branch
   git log -1 --format="%H %s"
   git rev-parse origin/main
   git log --oneline --left-right origin/main...HEAD -5
   git diff --stat
   ```

3. Read the nine handoff files and the governing files listed above. Treat [CURRENT-WORK.md](../../CURRENT-WORK.md) as a prepended ledger: the top is the latest note, and older sections keep their original dates. The September audit and the 5 December checkpoint are not overwritten by a later paragraph.
4. Check [PR 139](https://github.com/WB-DevWorld/AccessLobby/pull/139) and [PR 140](https://github.com/WB-DevWorld/AccessLobby/pull/140) before editing `docs/cursor-handoff/` or the qualification workflow. Do not discard uncommitted workstation files. On 11 December 2026 those were `WORKSPACE-GUIDE.md` (untracked), `apps/web/AGENTS.md` and `apps/web/CLAUDE.md` (untracked, generated by Next.js), and local edits to `.cursor/rules/identity.mdc`, `.gitignore`, `AGENTS.md`, and `CURRENT-WORK.md`. `local-archive/` is gitignored and contains private material. Do not commit it.
5. Match the user request to [NEXT_STEPS.md](NEXT_STEPS.md). State the outcome, the check you will run, and the stop condition. Ask only when a missing fact would change identity, live state, or a destructive git action.

## SESSION END

1. Inspect `git status` and `git diff`, including untracked files. Leave other branches and `local-archive/` untouched.
2. Update the handoff file that changed: status and the next action in [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md), a decision in [DECISIONS_LOG.md](DECISIONS_LOG.md), a defect in [ISSUES_AND_KNOWN_LIMITATIONS.md](ISSUES_AND_KNOWN_LIMITATIONS.md), and the sequence in [NEXT_STEPS.md](NEXT_STEPS.md). Add a dated paragraph at the top of [CURRENT-WORK.md](../../CURRENT-WORK.md) with exact evidence. Update this file when overall status, entry points, or release posture change.
3. Re-read the edited handoff files as if you had no chat history. Confirm every new relative link exists. Confirm no secret, token, password, private person identifier, or raw operator log was added.
4. Report the branch, SHA, what changed, which checks ran, which claims are untested, and one exact next action. Say whether the handoff edit is local only, pushed, or merged. This package was local only when it was created.

## Working agreement

- One person ID, one issuer/subject link, separate peer databases. See [PROJECT-CONSTITUTION.md](../../PROJECT-CONSTITUTION.md) and [OWNERSHIP.md](../../OWNERSHIP.md).
- Implementation, CI, published images, installation, human acceptance, and production are separate. A green local test does not promote a release.
- Cursor remains the serialized operator for protected live IAM, SMTP, WordPress, and deployment changes in the November mission ledger. A source session does not inherit that authority.
- Keep credentials, generated realm files, source packs, and chats out of Git. `.env` is ignored. `local-archive/` is ignored. Never copy `local-archive/sources/operations/` into documentation.
- Every substantive pull request declares `Closes #N`, `Relates to #N`, or `No issue` with a reason. Do not use a closing keyword for partial work. See [AGENTS.md](../../AGENTS.md).

## Where else to look

| Need | Start |
| --- | --- |
| Product summary and local commands | [README.md](../../README.md). The status date there is stale. The commands were not re-run in this audit. |
| File map, including the private archive | [WORKSPACE-GUIDE.md](../../WORKSPACE-GUIDE.md) |
| Execution history | [CURRENT-WORK.md](../../CURRENT-WORK.md) |
| Consumer protocol | [docs/integration-contract-v0.1.md](../integration-contract-v0.1.md) |
| Why a boundary exists | [docs/adr/](../adr/) and [DECISIONS_LOG.md](DECISIONS_LOG.md) |
| Operator procedures | [docs/runbooks/](../runbooks/) |
| Dated proof | [docs/qa/](../qa/) |
| Mission clock | [docs/production-readiness/README.md](../production-readiness/README.md). The canonical clock is on branch `evidence/production-readiness-20261129`. This checkout's copy is not that clock. |

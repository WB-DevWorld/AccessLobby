# Instructions for the next AI agent

Read [README.md](README.md) before this file. This file is the working method. The other files are the facts. If they disagree with a fresh `git` or HTTP observation, trust the observation and correct the file.

## Before any change

1. Read `AGENTS.md`, `WORKSPACE-GUIDE.md`, `PROJECT-CONSTITUTION.md`, `SOURCE-OF-TRUTH.md`, `OWNERSHIP.md`, `CURRENT-WORK.md`, and `docs/integration-contract-v0.1.md`.
2. Read the nine files in `docs/cursor-handoff/` in the order in the entry README.
3. Run the git commands in SESSION START. Include untracked files. The Next.js files `apps/web/AGENTS.md` and `apps/web/CLAUDE.md` are generated. `WORKSPACE-GUIDE.md` is the local map. `local-archive/` is private and gitignored.
4. Check open PRs 139 and 140. This package is `docs/cursor-handoff/`. PR 140 owns `docs/cursor-handoff/`. The folders do not collide. Two protocols remain until they are reconciled.
5. State which evidence label you are relying on: VERIFIED, LEDGER, ATTRIBUTED, or UNKNOWN. See the entry README.

Do not use chat history, a downloaded export, or `local-archive/sources/exports/` as the live specification. Those are leads. The live specification is this checkout plus a fresh runtime observation.

## Files to read first for a given task

| Task | Read before editing |
| --- | --- |
| Any product change | Constitution, contract, `apps/api/src/main.ts` route you will touch, and the matching store. |
| Sign-in or session | `apps/web/lib/oidc.ts`, `apps/web/app/auth/`, `apps/api/src/auth.ts`, `apps/api/src/identity.ts`, ADR 003 and ADR 019. |
| Organizations | `apps/api/src/organizations.ts`, ADR 006, the contract section that keeps `/v1/me` stable. |
| Admin or activation | ADR 015–017, `apps/api/src/operators.ts`, `activation-jobs.ts`, `activation-worker.ts`. Remember the CLI is the only role grant. |
| WordPress | `integrations/wordpress/README.md` and `docs/contract-v0.1.md` inside that plugin. Issue 59. Do not start from draft PR 60. |
| PWA | `docs/standards/PWA.md`, `apps/web/lib/pwa-worker.ts`. Issue 52. |
| IAM packages | `infra/keycloak/runtime/README.md`, `pins.json`, `expected-packages.tsv`, `packages.lock.json`. |
| Staging | `docs/runbooks/staging-delivery-workflow.md`, `.github/workflows/promote-staging.yml`, `infra/operations/promote_staging.py`. |
| UI copy or layout | `.cursor/rules/frontend.mdc`, `docs/ui/00-UI-IMPLEMENTATION-README.md`. |

`apps/web/AGENTS.md` warns that Next.js 16 in this repo is not the older Next.js you may remember. Read the local Next docs under `node_modules/next/dist/docs/` before using a router or caching API.

## Conventions to copy

- Durable IDs are UUIDs. Provider subjects stay in `iam_subject_links`.
- API imports use `.js` extensions.
- New SQL is the next file after `017`, registered in `apps/api/src/migration-files.ts`. Never insert `007` or `008`.
- New responses get a contract string. Optional fields only. Do not change `accesslobby.identity.v0.1`.
- Denials use stable error codes. Do not return exception text, tokens, SIDs, or provider subjects.
- Mutations recheck the actor and the expected version inside the transaction.
- Web mutations are same-origin server actions or route handlers. Tokens stay on the server.
- Tests that touch identity include a negative authentication case.
- Pull requests name the issue relationship honestly.
- Prepend `CURRENT-WORK.md`. Do not rewrite an old paragraph into a new conclusion.

## Areas that require extra caution

- `apps/api/src/main.ts` exception for client `accesslobby-web`: the account portal does not require an ordinary application grant. Other clients do, before a receipt is issued. The comment in that file is the constraint.
- Cookie writes on authenticated reads. A late `Set-Cookie` can destroy a newer login.
- Request budgets. A 429 in CI is not automatically a product bug and is not fixed by raising the production default.
- Operator MFA flag. Turning `OPERATOR_MFA_REQUIRED` on without engine enrollment locks operators out with `operator_step_up_required`.
- Service worker. Private documents, callbacks, API responses, and `Set-Cookie` responses must not become cached authority.
- Image audit. Previous fixes pinned exact rebuilt packages and kept the scanner strict. Do not add an ignore list.
- Live Dokploy, SMTP, IAM admin, WordPress estate, and object storage. This handoff does not authorize those writes.
- Public health SHA versus installed digest versus this git HEAD. They were three different things on 11 December 2026 (`850c95a` public, `8f63578` in the 5 December checkpoint, `135b692` in git).

## Work that is already done

Do not rebuild these unless a failing test or a new requirement says the current code is wrong:

- Person table, issuer/subject link, and `/v1/me`.
- Organization, invitation, application, grant, receipt, operator, review, activation, suspension, launch, and account-session schemas through migration `017`.
- The web routes listed in [ARCHITECTURE.md](ARCHITECTURE.md).
- The reference consumer's in-memory demonstration of the contract.
- The WordPress plugin tree at `0.1.0-alpha.9` as source. Estate acceptance is not done.
- The read-only qualification job's source on this branch. It still needs a green audit and a `main` deploy of the workflow file before anyone runs it.
- Desktop PWA evidence from 30 September 2026, inside that evidence file's scope only.
- The consumed monitoring-mail acknowledgement. Do not send another test.
- The successful activation attempt 1. Do not requeue it.

Building a second identity store, a second admin role system, or a second handoff folder will conflict with this one.

## How to verify before you change behavior

1. Find the test that already covers the behavior. API tests are `apps/api/test/*.test.ts`. Web tests are `apps/web/test/*.test.ts`.
2. Reproduce the failure before editing, when the task is a bug. Keep the original failure named in the ledger if the project has been doing that.
3. Run the narrowest suite, then `pnpm typecheck` for the package you changed. For operations changes, run the Python discovery in [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md).
4. For UI changes, exercise the flow in a browser: success, empty, denied, and error. Check a second page that reads the same state. Check keyboard focus if you touched controls.
5. Say which checks you did not run. This handoff's own author did not run the test matrix.
6. Do not claim CI, staging, backup, or production from a local pass.

## How to keep this package current

Update the handoff in the same change as the work, not in a later cleanup that nobody does.

| Event | Update |
| --- | --- |
| Behavior or evidence layer changes | [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md) row, session checkpoint, and the top of [CURRENT-WORK.md](../../CURRENT-WORK.md). |
| A choice that the next agent could reverse by mistake | Append [DECISIONS_LOG.md](DECISIONS_LOG.md) using the next `H-` ID. Long rationale still goes to an ADR. |
| A new bug, a closed blocker, or a doc that drifted | [ISSUES_AND_KNOWN_LIMITATIONS.md](ISSUES_AND_KNOWN_LIMITATIONS.md). |
| The recommended order changes | [NEXT_STEPS.md](NEXT_STEPS.md). Leave finished steps in place with the date they were finished. |
| Release posture, public SHA, or entry-point rules change | [README.md](README.md) status table. |
| A local command is found to be wrong | [DEVELOPMENT_GUIDE.md](DEVELOPMENT_GUIDE.md), and mark whether you ran it. |
| A route, table, or module moves | [ARCHITECTURE.md](ARCHITECTURE.md). |

Rules for those edits:

- Write facts you checked. Label the rest.
- Do not delete historical failures.
- Do not paste secrets, `.env` values, Dokploy keys, raw JWTs, mailbox contents, or private person identifiers.
- After editing, resolve every new relative Markdown link and confirm the target file exists.
- Re-read the status file as a stranger. If the next action is vague, name the file, the command, and the pass condition.
- If you cannot write, return the full proposed file text and say it is unapplied.
- If PR 140 merges first, merge its protocol into this package. Do not throw either one away. Extend its test rather than disabling it.

## SESSION END checklist

- `git status` reviewed. No `local-archive/`, `.env`, or generated realm files staged.
- Handoff files and `CURRENT-WORK.md` match the diff.
- Branch, SHA, checks, and the one next action are in the user-facing summary.
- Production is still **NO_GO** unless issue 10 was actually closed with evidence. If you think it changed, you must cite the new evidence in the status file before saying so.

## Authority order when instructions conflict

1. Current owner instruction in the active conversation, if it does not ask for a secret leak, a production claim, or a broken identity boundary.
2. Constitution, ownership, and ADR 021.
3. Integration contract and the code.
4. This handoff package and `CURRENT-WORK.md`, with dates.
5. Older audits, exports, and visual mockups.

A mockup never overrides a working login. A ledger paragraph never overrides a health check you just made. A health check never overrides a missing signed-in test.

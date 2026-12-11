## Work package

Issue and scope:

Issue disposition (choose explicitly for every substantive PR):
- `Closes #N` / `Fixes #N` / `Resolves #N`: this PR fully satisfies the issue's Definition of Done.
- `Relates to #N`: partial progress; list the remaining acceptance gate.
- `No issue`: explain why no issue is appropriate.

After merge, inspect every linked issue against its Definition of Done. Close completed issues with exact PR/SHA and required CI/runtime evidence; update partial issues with the remaining gate. A merged PR alone is not proof that an umbrella or deployment/acceptance issue is complete.

## Identity/security impact

Contracts, data, redirects, permissions, secrets, rollback:

## Evidence

Exact SHA, typecheck/tests/build, negative auth checks and staging smoke where applicable:

## Usable increment and resumption

Which person or operator can use this change, and what task can they finish? Record which environments have accepted the task, the previous compatible version, and where the next maintainer can find the recovery steps and remaining work.

## Shared project memory

- [ ] Read `AGENTS.md` and the three files under `docs/handoff/`. Compared the current base, implementation and outstanding work.
- [ ] Updated `IMPLEMENTATION_STATUS.md` and `CURRENT-WORK.md` with scoped evidence, checks, remaining gates and the next action.
- [ ] Appended significant decisions to `DECISIONS_LOG.md` and updated `docs/handoff/README.md` where applicable. Explain any unchanged areas.
- [ ] Reconciled concurrent edits and checked links. A new agent can start from the repository alone.

Memory changes, decision references, verification and first unresolved step

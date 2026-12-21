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

## Experience and accessibility quality gate

<!-- CI checks this section. Rules: docs/ui/EXPERIENCE-AUDIT.md
Answer yes or no. If no, give the reason and delete the table. If yes, fill in every row.
Result: Verified, Failed, Unknown or N/A. Failed and Unknown must cite a finding (EA-...) from the audit log. -->

Person-facing change:
Reason:

| ID | Check | Result | Evidence or reason |
| --- | --- | --- | --- |
| Q1 | The person knows what they are doing, for which account, and what comes next |  |  |
| Q2 | Empty, no match, loading, unavailable, restricted and expired each look different |  |  |
| Q3 | Nothing claims success before it is confirmed, and an outage never reads as "none" |  |  |
| Q4 | A refusal or locked setting names a real next step or who can change it |  |  |
| Q5 | Everything works by keyboard, with visible focus that returns to a sensible place |  |  |
| Q6 | Names, headings, errors and status messages reach a screen reader |  |  |
| Q7 | Contrast, light and dark, and reduced motion hold; colour is never the only signal |  |  |
| Q8 | Works at 320 px, on a phone, and with 200% text; targets are at least 24 px |  |  |
| Q9 | Words are plain, current and match the rest of AccessLobby, emails included |  |  |
| Q10 | Mistakes, expiry and signing in again can be recovered without losing work or repeating an action |  |  |

## Usable increment and resumption

Which person or operator can use this change, and what task can they finish? Record which environments have accepted the task, the previous compatible version, and where the next maintainer can find the recovery steps and remaining work.

## Shared project memory

- [ ] Read `AGENTS.md` and the three files under `docs/handoff/`. Compared the current base, implementation and outstanding work.
- [ ] Updated `IMPLEMENTATION_STATUS.md` and `CURRENT-WORK.md` with scoped evidence, checks, remaining gates and the next action.
- [ ] Appended significant decisions to `DECISIONS_LOG.md` and updated `docs/handoff/README.md` where applicable. Explain any unchanged areas.
- [ ] Reconciled concurrent edits and checked links. A new agent can start from the repository alone.

Memory changes, decision references, verification and first unresolved step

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

<!-- CI checks this section. Rules and hints for each row: docs/ui/EXPERIENCE-AUDIT.md
Answer yes or no. If no, give the reason and delete the table. If yes, fill in every row.
Result: Verified, Failed, Unknown or N/A. Failed and Unknown must cite a finding (EA-...) from the audit log. -->

Person-facing change:
Reason:

| ID | Check | Result | Evidence or reason |
| --- | --- | --- | --- |
| Q01 | Need: one person's real task gets easier, and nothing simpler would do |  |  |
| Q02 | Fit: words, look and components follow the design reference |  |  |
| Q03 | Journey: people can start, finish, leave and return to the same place |  |  |
| Q04 | States: each state is true and distinct; an outage never reads as "none"; a refusal names a next step |  |  |
| Q05 | Correctness: the effect happens once, within the person's authority |  |  |
| Q06 | Inclusion: keyboard, screen reader, contrast, 320 px, 200% text and 24 px targets hold |  |  |
| Q07 | Adaptation: device, theme, motion, network or role can change without losing work or protection |  |  |
| Q08 | Performance: no wasteful requests or bytes, and a slow dependency is survivable |  |  |
| Q09 | Trust: it is clear whose account this is and who can act, see or undo |  |  |
| Q10 | Evidence: what was checked, on which build, and what would reopen it |  |  |
| Handoff | If another person, app or service must act: the success event is named and both sides were tested |  |  |

## Usable increment and resumption

Which person or operator can use this change, and what task can they finish? Record which environments have accepted the task, the previous compatible version, and where the next maintainer can find the recovery steps and remaining work.

## Shared project memory

- [ ] Read `AGENTS.md` and `STATUS.md`, searched `docs/handoff/decisions/` and `DECISIONS_LOG.md` for this area, and checked open PRs for overlapping work.
- [ ] This description holds the evidence: exact commands and results, what was not verified, the remaining gate and the next step.
- [ ] Updated `STATUS.md` in this PR if what runs where, work in progress, owner blockers or the next action changed (or: no change).
- [ ] Updated the documents this change affects, as `docs/handoff/DOCUMENTATION_MAINTENANCE.md` says (or: none affected), and listed any new guide in `PROJECT_KNOWLEDGE_INDEX.md`.
- [ ] Added each significant decision as its own file in `docs/handoff/decisions/` (none appended to `DECISIONS_LOG.md`) and updated `docs/handoff/README.md` if the map or procedures changed.

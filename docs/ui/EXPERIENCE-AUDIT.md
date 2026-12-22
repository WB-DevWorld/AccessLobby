# AccessLobby experience audit

The living list of known experience and accessibility gaps in AccessLobby: the website, the sign-in pages, emails, the operator console and the WordPress connector's screens. The owner adopted it, with the quality gate below, for AccessLobby on 22 December 2026 ([XQG-001](../handoff/DECISIONS_LOG.md#xqg-001)). Other products adopt through their own record.

## How it works

- **Add a finding** in the same pull request that discovers it. Use the next free number. Never reuse or renumber an ID, and never delete a row: change its state.
- **Close a finding** by setting its state to `Fixed` and naming the PR and what was checked. A merged change that nobody has checked stays `Open`.
- **Pull requests** answer the [quality gate](#the-pull-request-quality-gate). A result of `Failed` or `Unknown` must cite an `Open` or `Accepted` finding here.
- Record what was observed. Something nobody has tested is `Unknown`, not a pass.

| Severity | Meaning |
| --- | --- |
| S1 | Blocks a person, misleads them about something that matters, or is a critical accessibility barrier. Fix before merging. |
| S2 | A real obstacle or a missing proof for a main journey. Fix before the journey is called accepted, unless the owner records an exception. |
| S3 | Minor: the person succeeds, with avoidable effort or doubt. |
| S4 | Polish. |

States: `Open`, `Accepted` (the owner decided to keep it; name the decision), `Fixed`.

## Findings

One line per finding. CI checks the ID, severity and state columns.

| ID | Severity | State | Where | Finding | Next step | Evidence |
| --- | --- | --- | --- | --- | --- | --- |
| EA-001 | S2 | Open | Apps list, restricted app card | The card says "Ask the app’s administrator for an entry grant." but does not say who that is or how to reach them. The empty list ("Ask your app’s administrator for its sign-in link.") has the same dead end. | Show a contact the app owner has supplied and AccessLobby has reviewed, or the operator support contact. Do not invent a route. | Source read 21 December 2026: `apps/web/components/app-cards.tsx`, `apps/web/components/available-apps.tsx`. |
| EA-002 | S2 | Open | Main journeys: sign up, sign in, recover, open an app, manage an organization | No study with real participants. Whether people understand the restricted card and the difference between AccessLobby and an app is unproven. | Run a small moderated study, starting with a person refused entry to an app. | None recorded in this repository. |
| EA-003 | S2 | Open | Website, sign-in pages, operator console | No screen reader or real phone pass is recorded. Automated axe checks and emulated widths do not replace one. | One pass with NVDA on Windows and one with VoiceOver or TalkBack on a phone, for sign-up, sign-in, recovery and opening an app. | `CURRENT-WORK.md`: the 13 December sweep lists both under "Not checked"; [issue 52](https://github.com/WB-DevWorld/AccessLobby/issues/52) covers the installed app. |
| EA-004 | S3 | Open | Identity page, "Download my data" | The page promises "everything AccessLobby holds about you", but each list stops at 1,000 rows. Only a `truncated` field inside the file says so. | Say on the page that very long histories are cut and how to ask for the rest, or remove the limit. | Source read 21 December 2026: `apps/api/src/account-export.ts`, `apps/web/app/identity/page.tsx`. |
| EA-005 | S3 | Accepted | Identity page, account deletion | A person can request deletion but cannot complete it. An operator does. | None unless deletion volume makes it impractical. Keep the waiting state clear. | Owner decision [DAT-001](../handoff/DECISIONS_LOG.md#dat-001). |
| EA-006 | S3 | Open | Website and sign-in pages | Speed for real visitors is not measured (largest paint, interaction delay, layout shift). | Decide whether to measure it, and how, without tracking people. | No measurement found in the source on 21 December 2026. |

## The pull request quality gate

Every pull request carries the section "Experience and accessibility quality gate" from the [template](../../.github/pull_request_template.md). The `quality-gate` CI job reads it from the live PR description, and the required `verify` check waits for it.

- **`Person-facing change: no`** needs a reason. CI refuses it when the PR changes website pages, components, styles or public files, design tokens, the sign-in or email theme, or the WordPress connector's screens.
- **`Person-facing change: yes`** needs all ten rows, each with a result and evidence.

| Result | Use it when | Evidence column |
| --- | --- | --- |
| Verified | You observed it on this change | What was checked and where |
| Failed | You observed that it does not hold | An `Open` or `Accepted` finding ID and a short note |
| Unknown | Nobody has checked | An `Open` or `Accepted` finding ID and a short note |
| N/A | The check cannot apply to this change | Why |

A cited `S1` finding that is still `Open` fails the check. If CI fails, edit the PR description and choose **Re-run failed jobs**: no new commit is needed. Pull requests opened by bots that touch nothing person-facing are exempt.

CI proves that the section is complete, not that it is true. Reviewers still read the evidence. An edit made after the check passed is not re-checked until CI runs again.

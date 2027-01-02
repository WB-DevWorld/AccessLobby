# AccessLobby design reference

**Version 1.4 · 31 December 2026 · Owner: the AccessLobby product owner · Decision: [XQG-002](../handoff/DECISIONS_LOG.md#xqg-002)**

The one maintained description of how AccessLobby should look, sound and behave. It applies to the website, the sign-in pages, emails, the operator console and the WordPress connector's screens. Product architecture and permissions stay with their own documents; this page links to them.

**Keeping it current.** A pull request that changes a rule here changes this page too, raises the version (1.1 for an addition, 2.0 when an existing rule is reversed) and adds a line to the [history](#history). The pull request's author maintains the text. Only the owner reverses a rule.

## Who it is for and what it does

| Person | Main job |
| --- | --- |
| Someone using a connected app | Get in, come back, and get out, knowing whose account they are using |
| Organization owner or administrator | Invite, change and remove members |
| App owner or developer | Register an app, prove its domain, decide who enters |
| Operator | Review, support and investigate, with every change recorded |

**Feeling:** reassuring. A sign-in page is plain and calm. Operator and developer screens are dense and precise.

**The promise.** At every step a person can tell what they are doing, for which account, what changed, what needs their attention and where to go back to.

## What counts as success

Success is confirmed by the product that owns the result, never by the step before it. A confirmed sign-in does not establish membership of an app.

| Handoff | Success event | Confirmed by | Must never be shown as success |
| --- | --- | --- | --- |
| Sign in to an app | The app admits the person | The app | AccessLobby signed the person in |
| Ask for entry to a restricted app | The app's owner records a grant | AccessLobby's grant record, then the app | The person sent a request |
| Invite someone to an organization | The invited person accepts | AccessLobby's membership record | The invitation was sent |
| Register an app | Domain proven, reviewed and activated | The activation record | The request was submitted |
| Verify or reset by email | The person uses the link | The sign-in service | The email was sent |
| Ask for account deletion | An operator completes it | The deletion record | The request was saved |
| Recover an account without its email | The wait ends, two operators approve and the email is changed | The recovery record, then the person's own sign-in | The request was saved, or one operator approved |
| Sign out everywhere | Each app ends its own session | Each app | AccessLobby's own session ended |

## States

Design each one that can occur. They must read differently from each other.

| State | What the person must learn |
| --- | --- |
| Empty | Nothing here yet, and how the first item arrives |
| No match | Something exists, but the filter hides it; offer to clear the filter |
| Unavailable | It could not be checked. Never "none". Offer to try again |
| Loading | Something is on its way. Never guess the signed-in state |
| Offline | A connection is needed. Never show an earlier person's identity or access |
| Pending | Who acts next, and that nothing is final |
| Partial | What worked, what did not, and how to finish the rest |
| Conflict or expired | Someone or time changed it; show the current value and let the person decide again |
| Restricted | That it is not allowed, who decides, and a real next step |
| Failed | What did not happen, and whether trying again is safe |
| Confirmed | What changed and for whom |
| Reversed | That it was undone, and what remains |

## Screen rules

1. **A refusal names a real next step.** If nobody can help, say so. Do not invent a contact or an approver.
2. **Dialogs are for one bounded decision.** Focus moves in, Escape closes, and focus returns to the control that opened it or its nearest successor. Longer work gets a page.
3. **Signing in again returns to the exact page.** A new signed-in page must be accepted by `apps/web/lib/auth-return.ts`; `getting-in.test.ts` fails if it is not. Never repeat an action that has consequences without asking again.
4. **A setting shows its effective value, where it comes from and who can change it.** Also when it is locked.
5. **Unsaved work is protected** from navigation and from an app update, including one started in another window.
6. **Forms allow paste and password managers.** Errors name the field and the fix.
7. **Keyboard, names and order.** Everything works without a mouse, focus is visible, and headings and status messages reach a screen reader. The target is WCAG 2.2 AA.
8. **Size.** Pages work at 320 CSS px and with 200% text. Targets are at least 24 by 24 px.
9. **Colour is never the only signal.** Light, dark and reduced motion all hold.
10. **Weight and speed.** A first visit to a main page stays under 200 KB compressed; CI checks it. Speed targets for pages people visit, at the 75th percentile: largest paint 2.5 s, interaction 200 ms, layout shift 0.1. The result of a press is there in about 1 second, 2 at most. The first three are Google's; the last is a recommendation ([SPD-002](../handoff/decisions/SPD-002.md)). These are goals. Real visits are counted for the first three ([SPD-001](../handoff/decisions/SPD-001.md)).
11. **Personal and organization context is always explicit.** What a screen shows never decides what a person may do; the API does.
12. **People are shown by name.** The start of the ID is the small print beside it, and a missing name is explained in words. The rules and the components: [Showing people](../standards/SHOWING-PEOPLE.md).
13. **Sign-in pages on phones are compact, not small.** Up to 480 px wide the logo, heading and spacing step back. Typed text stays 16 px, because iOS zooms the page into anything smaller; fields and buttons stay 44 px high. On a 360 by 640 px screen AccessLobby's own sign-in page fits without scrolling and the sign-up button is visible. CI checks this.

## Look, components and words

- **Colours and shape** come from `design/tokens.json`. Never edit the generated files. The website and the sign-in pages keep their two different blues by owner decision.
- **Components** live in `apps/web/components/`: `ui.tsx` (cards, badges, unavailable and access panels), `action-form.tsx` (confirmation, unsaved work, one submission), `app-shell.tsx` and `public-shell.tsx`. Reuse them before adding one.
- **Words** are short and say what the person can do. Use "sign in", "app", "your AccessLobby ID", "the team that runs the app". Keep protocol terms for developer and operator screens. Say what a button does: "Close sign-up", not "Submit".
- **Emails** are product screens. They carry the app or AccessLobby name, one purpose, the expiry, and what to do if the person did not ask for it.
- **An app's own brand** may appear on the sign-in page only through reviewed settings. The real sign-in address stays obvious.

## Tests

| What | Where |
| --- | --- |
| Widths, targets, contrast, keyboard, states and submissions | `infra/scripts/ui-browser-smoke.mjs` |
| Return after sign-in, sessions, app list | `infra/scripts/round14-account-browser-smoke.mjs` |
| Offline page and updates | `infra/scripts/pwa-browser-smoke.mjs` |
| Generated colours and contrast | `infra/scripts/test_design_tokens.py` |
| People | [Second app study](../runbooks/second-app-study.md) |

## Related documents

[UI pack index](00-UI-IMPLEMENTATION-README.md) · [surface boundaries](01-PRODUCT-SURFACE-BOUNDARIES.md) · [routes](02-INFORMATION-ARCHITECTURE-AND-ROUTES.md) · [data truth](03-DATA-TRUTH-AND-FIXTURE-POLICY.md) · [sign-in pages](07-KEYCLOAK-AUTH-SURFACE.md) · [PWA standard](../standards/PWA.md) · [experience audit](EXPERIENCE-AUDIT.md) · [completion review](COMPLETION-REVIEW.md)

Where an older page in the UI pack disagrees with this one about look, words or behaviour, this one wins.

## History

| Version | Date | Change |
| --- | --- | --- |
| 1.3 | 29 December 2026 | Rule 13: compact sign-in pages on phones, asked for by the owner |
| 1.2 | 28 December 2026 | Rule 12: people are shown by name ([NAM-002](../handoff/decisions/NAM-002.md)) |
| 1.1 | 22 December 2026 | Page weight budget added to rule 10 |
| 1.0 | 22 December 2026 | First version, gathered from the UI pack and the screen rules the owner adopted |

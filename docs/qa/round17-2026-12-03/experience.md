# Round17 PWA continuity and common experience

Baseline: `b3e6ac1b03f130a8701e689464a87805925e5ffd`.
Relates to #48, #52 and #85. Source/local runtime evidence only.

## 11. Preserve old static assets for a page kept open through an update

The worker retained one previous `accesslobby-static-*` cache during activation,
but its static fetch handler consulted only the current build's cache. An open
page could therefore lose an already cached, exact old JavaScript or stylesheet
when the new deployment stopped serving it or the connection failed.

The new generated-worker regression reproduced the missing old JS and CSS
delivery before the fix. Of five cases, one current-cache precedence control
passed; the two old-asset cases failed on the network error and two negative
controls differed only in their expected lookup observations. This is one
delivery defect, not four independent security failures.

The bounded fix consults the current build first, then the newest previous
owned static cache, using the exact request URL, and then the network. It never
searches unrelated or older obsolete caches. Existing cache-error fallback,
detached writes, neutral navigation fallback and activation protections remain.
Private HTML, API, cross-origin and mutation requests are outside this path.

All 38 focused PWA cases pass: 33 existing controls and five new retained-build
cases for JS, CSS, current-build precedence, unrelated/obsolete-cache refusal
and exact-query matching. The production Next/native Chromium smoke also
passes. It primes two owned temporary static assets under synthetic build A,
removes them before B starts, observes their origin404, then delivers their
exact previous bytes to the unchanged peer page through the new worker after
explicit activation. The existing offline, critical peer, dirty-form,
unresponsive-peer, retry, peer-no-reload and presentation-state controls pass.
The temporary static files and owned server/browser are cleaned up.

## 12. Verify ordinary controls and native pointer completion

No experience component change was required. The existing responsive account
navigation, permitted operator discovery, revoked/ordinary/unavailable states,
step-up remedy, delayed navigation hint, optional-storage failures, theme
continuity and public no-JavaScript sign-in pass all 25 production-browser
groups at 390, 768 and 1366 pixels. No page error occurs. The fixture accepts
only synthetic API reads; it changes no real person or role.

The existing cold no-JavaScript account fixture now verifies pointer completion
in addition to its accepted keyboard route. The native required checkbox
prevents an unchecked pointer submission. After deliberate confirmation, one
record ends, the matching filters and remaining cards survive, and reloading
does not replay the command. All six account-browser groups pass with zero
runtime errors and successful owned cleanup. This fills the previously open
**local** pointer-proof gap; it does not establish installed/host acceptance.

Six focused native-form, identity-language and unauthenticated recovery cases,
web TypeScript checking and a production Next16.4.6 build also pass.

## Reproduction commands and limits

Run from the repository root after a locked install:

```sh
pnpm --filter @accesslobby/web build
pnpm --filter @accesslobby/web typecheck
pnpm --filter @accesslobby/web exec node --import tsx --test test/pwa-retained-static.test.ts test/pwa.test.ts test/pwa-activation.test.ts test/pwa-cache-resilience.test.ts test/pwa-lifecycle-resilience.test.ts
pnpm --filter @accesslobby/web exec node --import tsx --test test/native-form-patterns.test.ts test/identity-language.test.ts test/recovery-page.test.ts
node infra/scripts/pwa-browser-smoke.mjs
node infra/scripts/round14-account-browser-smoke.mjs
node infra/scripts/round14-experience-browser.mjs
```

The local browser is the existing trusted Chromium158 executable supplied via
`UI_BROWSER_EXECUTABLE`. The system Chromium launcher has no target binary;
no browser was downloaded. The locked dependencies were reused with local
pnpm11.25.0; the declared package manager remains11.19.0. This is not exact
hosted-toolchain qualification. [Account report](experience-account-browser.json)
and [responsive experience report](experience-browser.json) retain their actual
scope and results. Raw local logs stay outside Git.

Native browser checks use a compiled production app and owned loopback
fixtures. The PWA test uses two synthetic runtime build IDs at one origin,
not two separately published artifacts. Its neutral test cookie is not an
authenticated-session proof. Native IAM, real API/host journeys, actual
installed Android/iOS, OS cold start and release-artifact A-to-B qualification
remain separate gates. No host, IAM, mail, provider, schedule, WordPress,
operator grant, migration, dependency or runtime pin changes occurred.

The earlier preserved `a26ddcc` callback/PWA review was read before editing;
its PWA source was unchanged and does not duplicate this static-cache fix.
An independent read-only authentication-lane review found no blocker within
the static eligibility, exact-match and two-generation boundaries; tests were
not counted again. Cache ordering retains the existing insertion-order rule.
These checks do not constitute a complete WCAG2.2AA evaluation.

Observed worker interval: `2026-12-03T00:22:19Z` through
`2026-12-03T00:28:00Z`; the root shared interval covers this parallel work.
The coordinator owns shared ledgers and integrates the exact UTC interval.
Production remains NO_GO.

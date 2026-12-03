# Native pointer gate — retained hosted failure and bounded diagnostics

The original hosted verify job `144242856147` in run `47103435276` failed the
existing no-JavaScript native pointer confirmation phase with `TimeoutError`,
`endedCommands: 1`, source line190. Its first three groups passed and owned
cleanup passed. Line190 combined checkbox checking and confirmed-button
clicking, so that record cannot identify which action failed. The original
failure remains a release-gate failure.

The actual hosted install log identifies Chrome/headless shell153.0.8010.12,
Playwright browser build1243. The root's unchanged local baseline at
12:20:41–12:20:44 passed all six groups on local Chromium158. A bounded local
diagnostic run also passes six groups on browser158.0.8127.0. Neither local
pass establishes a cause or replaces hosted acceptance. Installing the exact
locked browser into an owned scratch directory was refused with HTTP403
`Site Unavailable`; no matched local153 result is claimed.

The fixture now records actual `browser.version()` and separate pointer
subphases: opening native details, invalid submission, checking required
confirmation, and confirmed pointer submission. Bounded observations record
viewport/scroll, details state, checkbox validity/checked/focus, button state,
rectangles and four-element hit stacks consisting only of tag names and
target/mobile-navigation booleans. Failure detail is capped at2400 characters
after fixture secret redaction. A missing/detached diagnostic target reports
unavailable rather than concealing the original action failure.

No pointer action was removed, forced, retried or converted to a programmatic
submission. Required-field refusal, actual checked/valid state, deliberate
pointer submission, exactly one new command, remaining cards, filter continuity,
reload without replay, no horizontal overflow and no-JavaScript context remain.
The checked/valid assertions are now explicit in the pointer phase as well as
the keyboard phase. Product source and the already built runtime are unchanged.

[The retained record](native-pointer-diagnostic.json) embeds the exact original
hosted report and the local diagnostic report. Local158 observations found both
targets unobstructed; smooth scrolling, hover transitions or a browser-native
validation popover remain hypotheses, not established causes. Diagnostic
observation itself adds timing, so a later passing observation alone cannot
prove which mechanism mattered. A fresh exact-source hosted153 result and,
if it fails, its new subphase/actionability record are still required.

`node --check` and `git diff --check` pass. No product correction or hosted
acceptance is claimed by this diagnostic-only change. No host, IAM, mail,
WordPress, provider or production state changed; production remains **NO_GO**.

Observed diagnostic work: `2026-12-03T12:21:22Z`–`2026-12-03T12:25:26Z`,
244seconds through the evidence-record boundary. Parent owns shared UTC-union
accounting; later packaging is not an additional host observation.

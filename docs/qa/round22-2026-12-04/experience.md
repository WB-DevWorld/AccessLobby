# Round22 keyboard access and installed-device boundary

Base actual main: `a90c5ebec0b5ccc17540ad8162526fe3093bbf61`, tree
`3372eff6fd33beebc83d6ec75903ddf1e023bd59`. The product constitution, source
of truth and integration contract are unchanged from the already-read baseline.
This review covers keyboard accessibility and the existing user/device
acceptance package; it does not repeat accepted PWA/cache controls.

## Reproduced accessibility defect

A keyboard user focusing **Skip to main content** sees white text on the
near-white inverse surface in dark mode. The actual `SkipLink` component and
all three real CSS layers were compiled/mounted with production React in an
owned loopback fixture. Chromium158.0.8127.0's native Tab key focused the actual
link, which was inside the viewport. Its computed contrast was only **1.104:1**
for both system-dark and explicit-dark themes. Both light variants were readable.
The [before receipt](experience-skip-link-before.json) records the actual failed
assertion and exact component/CSS SHA256 values; no color token was substituted
in that reproduction.

The correction changes one CSS declaration: the inverse control uses the
existing `--bg` foreground with its existing `--text` background. The
[after receipt](experience-skip-link-after.json) shows all four system/explicit
light/dark combinations passing, at **17.13:1** in dark mode and **15.77:1** in
light mode. Keyboard focus, viewport visibility and contrast are measured from
the rendered control rather than inferred from class names or a source snapshot.

The existing production keyboard UI group now checks that focused state across
the same four theme combinations, without adding a new broad UI matrix or
changing its named group count. Ordinary accessibility scans run while the
skip link is offscreen; those scans alone did not cover this focused state.
The production script's syntax and the scoped source diff pass their checks.
Exact successor production build/UI/CI/image qualification remains required;
local component proof does not establish those later gates.

## Reproduction scope

The [portable fixture](focused-skip-link-browser.mjs) imports the actual component
and loads `style.css`, `alignment.css`, and `refinement.css` in their real order.
It uses an already installed exact-lock compiler/React/Playwright and an
explicit `AL_BROWSER_EXECUTABLE`. Run it with an optional JSON output path:

```sh
AL_BROWSER_EXECUTABLE=/owned/chromium node docs/qa/round22-2026-12-04/focused-skip-link-browser.mjs /owned/result.json
```

The fixture supplies a minimal browser `process.env.NODE_ENV` object for unused
Next imports in this isolated component bundle. The first exploratory attempts
failed because that fixture prerequisite was missing; those setup timeouts are
not claimed as product failures. The successful before/after observations use
the same corrected fixture. This is an actual component/CSS/browser check, not
a full Next application, authenticated journey or installed-device result.

## User journeys and devices still requiring acceptance

The accepted physical Windows desktop result and closed Issue48 retain their
original artifact/date scope. Issue52 remains open for real Android Chrome and
iOS Safari installation, OS close/reopen, genuine sign-in and both logout
choices, offline/reconnect, stable-origin A-to-B update, and applicable
multi-window/unfinished-step behavior on the selected qualified artifacts.
This environment's headless Chromium, responsive viewport and API flags provide
no substitute for those physical observations. No private browser, device,
protected host or deployment was operated here.

The current installed source/IAM baseline and the remaining consumer,
WordPress, recovery, provider and monitoring coverage gates remain dated
observations. The owner-confirmed test arrival/receipt acknowledgement is not
reopened as missing, and no new send is permitted. Neither this focused repair
nor its browser fixture establishes another package's installed acceptance.
No runtime policy, cookie, identity, cache, database, grant, dependency, image
selection or WordPress state changes. Production remains **NO_GO**.

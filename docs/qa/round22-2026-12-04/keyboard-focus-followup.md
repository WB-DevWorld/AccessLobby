# Round22 focused-state test precondition correction

The first PR130 head `edb8e0dcd60a27126f8848d9bba66112bedd7770` failed CI
47416001114, verify job145331751285. Its original UI artifact15883947381 has
SHA256 `2b1a49f4da749a77a954ad779ba3752081939a94efdaf29fcabf719fc9b5144c`;
the original380-byte report has SHA256
`bb8dc53daa1e26411c8b6e150e6a5a1b2b00eab77adc9dbd737ee196c3aa80fe`.
The record remains an unqualified failed head:14 groups passed and only the new
keyboard/theme group failed at `light/dark`, with focus true, visibility false
and contrast17.13038956829212. It contains no failed-control rectangle or failure
screenshot. Its exact underlying visibility cause remains unobserved; no
animation, viewport size or rendering cause is retroactively assigned to it.

## Owned actual production reproduction

The existing independently built Next16.4.6 application from67dff00 was copied
into an isolated edb-based worktree, preserving its pnpm symlinks. Its complete
`apps/web` input tree `c9697c027d601be72da4952d6998ca412032365f` equals edb's
web tree. The first attempted copy dereferenced those links and could not find
`@swc/helpers` before any UI ran; this was an owned fixture-copy failure, not a
product or hosted-CI result. The build itself and shared worktrees were untouched.

The actual full production UI fixture ran against its owned loopback synthetic
identity API and Chromium158.0.8127.0. Diagnostic-only instrumentation retained
the original immediate assertion and sampled the same focused element over six
bounded pairs of animation-frame callbacks. No CSS or control state was changed
by those samples. The [geometry receipt](keyboard-focus-before-geometry.json)
and [local failed report](keyboard-focus-local-before-report.json) reproduce the
same failing `light/dark` assertion:

- Immediately: focus and `:focus` true, document focus true, scroll0/0,
  rectangle top-68.75/bottom-20.78125, computed transformY-76.75, contrast17.13.
- At the first observed frame pair: the same element stays focused, rectangle
  top8/bottom55.96875 and transformY0, wholly inside1366×900. It remains visible
  through all subsequent recorded samples.

This establishes a locally reproduced precondition error: focus state alone
was sampled before the visible focused geometry had settled. It does not prove
an animation or the more precise browser-level cause of the original hosted
failure. The local run also had14 passing groups and one failure.

## Correction and bounded validation

Only `infra/scripts/ui-browser-smoke.mjs` changes in this follow-up. After
`focus()` the test polls the actual focused element and its positive viewport
rectangle on browser frame callbacks, with a five-second fail-closed bound.
A permanently hidden or unfocused element still fails. The final focus,
visibility and4.5contrast assertions are retained independently, along with
all four system/explicit theme cases. No fixed sleep, retry, runtime CSS change,
new test group, threshold reduction or broader timeout is introduced.

The unmodified corrected full production script then passed all15 named groups,
with no console errors. The optional axe group was not run locally. The
[after report](keyboard-focus-local-after-report.json) and
[scoped proof](keyboard-focus-followup-proof.json) retain exact inputs and log
hashes. Syntax and diff checks pass. Fresh exact changed-head CI remains required;
this local result is not a successful unchanged rerun or hosted/main/publication
qualification. No actual IAM, physical device or protected-host acceptance is
claimed. Production remains **NO_GO**.

# Round18 experience — offline cache custody and reconnection

Baseline source: `9f15350436f20d09552cb75c5af2c4fb034db0ef`. This lane continues
planned areas11 (PWA update/offline behavior) and12 (accessible, understandable
actions). It changes two actual PWA recovery defects; no visual redesign or
new account/authorization feature is introduced.

## Actual defects and correction

1. A navigation's offline fallback used unrestricted `CacheStorage.match`.
   Cache Storage is shared by same-origin applications, so an unrelated cache
   could supply `/offline.html`, even before an owned shell, or in place of the
   inline neutral fallback after failed owned precaching. The actual worker now
   checks only its current cache and retained preceding owned generation, then
   returns its existing neutral503/no-store fallback. No identity/API document
   is added to its cache policy.
2. Initial service-worker registration happened only at mount. If registration
   failed, reconnect/focus checks returned with no registration and never
   recovered without reload. Reconnection now retries the real registration;
   in-flight registration is single-flight, successful registration is reused,
   and a successful check clears its obsolete error. Existing check throttling,
   backward-clock recovery, explicit activation and dirty/critical-window gates
   remain in force.

The executable regressions first ran against unchanged runtime source:
**8 cases,4 passed/4 failed**. Registration stayed at1 attempt after reconnect;
three offline-cache cases returned the unrelated synthetic document. The final
PWA suite passes **42/42**, including those four regressions and concurrent
reconnect/focus coalescing. TypeScript checking passes.

## Actual production-browser verification

`next build --webpack` passes using locked Next16.4.6. Chromium158.0.0 executes
the resulting production standalone server with loopback-only fixtures:

- `infra/scripts/pwa-browser-smoke.mjs` passes real service-worker registration,
  offline neutral navigation, an actual unrelated-cache/failed-owned-precache
  control, explicit A-to-B activation, critical and dirty peer refusal,
  unresponsive-peer retry, no other-window reload, preserved state and retained
  old hashed assets after real origin404.
- `infra/scripts/round15-account-pwa-browser.mjs` passes **6 groups**, including
  an injected first-registration failure, actual same-document reconnect and
  successful real worker control; denied optional storage/channel cases at
  390/1366px; and backward-clock rechecking/throttling.
- `infra/scripts/round14-experience-browser.mjs` passes **25 groups** against
  actual production UI: keyboard-openable operator navigation at390/768/1366px,
  denied/revoked/unavailable authority visibility, deliberate step-up discovery,
  delayed hints preserving account content, preference-storage faults and
  theme continuity, and native public sign-in without JavaScript. It reports
  no unhandled page errors. Existing correct area12 source required no edit.

The exact sanitized browser reports and source/log SHA256 bindings are in
[experience-proof.json](experience-proof.json). Browser acceptance here uses
synthetic loopback identity/discovery and owned temporary browser/cache fixtures.
It establishes neither native live IAM nor a selected host, physical Android/iOS,
WCAG conformance or production acceptance.

## Retained failures and build limit

The first typecheck caught introduced nullable closure capture; a stable
`registered` binding repairs it. The first default Turbopack build refused the
local out-of-worktree dependency symlinks; it is not relabeled as a passing
default build. The root lane will qualify its actual integrated default build.
The first browser recovery run also caught an introduced all-check in-flight
guard that discarded a rollback-triggered update while a prior update was
pending. The single-flight gate is now limited to registration. The original
clock expectation is unchanged and passes; the failed result/log fingerprint
is retained. Final runtime source stayed stable through build and browser runs.

No dependency, lockfile, runtime pin, migration, live account/grant, identity
mapping, IAM/SMTP policy, WordPress estate, provider, schedule or physical device
changed. No message was sent. Production remains **NO_GO**.

Observed active lane interval: `2026-12-03T11:53:45Z`–`2026-12-03T12:03:27Z` (582seconds), through
final documentation/validation. Parallel overlap belongs to the parent's shared
UTC-union clock, not an additional per-lane mission charge.

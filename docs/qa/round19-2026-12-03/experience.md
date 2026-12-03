# Round19 experience — keep retained assets while the next worker waits

Baseline main: `3b54ef5f482a3ca9f0b80f1f8ad87eb8ba2fcc22`. This continues
package12's existing PWA update/offline/degraded behavior. The previous round's
registration/reconnection and owned offline-shell corrections remain intact.

## Defect and actual reproduction

The active worker selected its previous cache as the last non-current cache.
When A's old document survived B activation, A's cached hashed assets were still
needed. Installing C created its cache **before C activated**. Active B then
looked in waiting C instead of retained A; if the origin had removed A's assets,
the old open document could no longer load them.

The actual generated worker first ran seven retained-asset cases: **5 passed,
2 failed** (JavaScript/CSS with a future waiting cache). An initial production
Chromium run with ordinary `fetch` passed; that result is retained and did not
isolate the browser's separate HTTP cache. The corrected causal control uses
`fetch(path, { cache: 'no-store' })` at the same static URL, leaving Cache Storage
handling intact. The unchanged baseline production worker then returned actual
origin404 **Not Found** instead of the retained A JavaScript. The baseline
browser build's PWA source SHA256 matches the baseline Git object exactly; it
is not presented as an independently rebuilt complete main artifact.

## Correction

Activation remembers the actual retained predecessor and persists small,
replaceable lineage headers on the already-allowed neutral `/offline.html`
cache entry. A restarted worker reads that lineage; an activation ordinal,
independent of wall-clock/build-SHA ordering, distinguishes an activated
predecessor from a waiting cache and supports rollback to a retained cache ID.
Legacy unmarked caches use bounded preceding insertion order at read time.
Only the current and selected preceding caches survive activation cleanup.

No extra cache URL/store or identity data is introduced. This metadata carries
no authentication or authorization meaning. Its activation reads/writes are
optional and separately bounded500ms; a stalled metadata write cannot block
claiming clients. If browser storage cannot preserve lineage/assets, offline
retention cannot be guaranteed; actual network delivery remains the fallback.

## Validation

- **48 PWA tests pass**, including the two original regressions, a restarted
  active worker with a waiting successor, rollback to an existing cache, an
  explicitly empty predecessor, stalled metadata write, exact static URLs,
  obsolete/unrelated cache exclusion and existing update/window/offline guards.
- TypeScript checking and the default **Next16.4.6 Turbopack production build**
  pass with physical in-checkout locked dependencies.
- Real **Chromium158.0.8127.0** on the final production standalone app passes the
  existing PWA smoke plus waiting-generation retention: real origin404,
  active B serving A's assets while C remains waiting, unchanged peer document,
  deliberate A-to-B activation, dirty/critical/unresponsive peer refusal,
  state preservation and owned offline-cache isolation.

[experience-proof.json](experience-proof.json) binds source/log SHA256 values,
actual build ID, both baseline browser observations and final results. Raw logs
remain outside public Git; their SHA256 values identify log contents, not
credentials. Final runtime source stayed stable through build/browser execution.
Three synthetic runtime build IDs use one compiled app at one loopback origin;
this is not three separately qualified releases, an OS installation or physical
Android/iOS acceptance. No broader UI/product patch was needed.

No dependency, lockfile, schema, role, realm/mail policy, provider, WordPress
estate, installed pin or live data changed. No message was sent. Source/host
qualification remain separate; production stays **NO_GO**.

Observed interval: `2026-12-03T16:41:12Z`–`2026-12-03T16:53:55Z`, 763seconds through documentation/
verification boundary. Parallel time counts by the parent's shared UTC union.

# PWA cold metadata read — independent review correction

Independent review of `39eba9d4907dac18f748cd6a9a93575375d5ba1f` found a
missed boundary: activation metadata work was bounded, but a restarted worker's
static-asset path still awaited optional `/offline.html` lineage without a
limit. A stalled metadata read could therefore hide a ready network response.
The original lineage qualification remains dated evidence, not acceptance of
this missed case.

The new executable regression runs the actual generated worker with healthy
ordinary asset lookups, a ready network response and **only** the optional
metadata lookup stalled. Before correction its lineage suite was **4 passed /
1 failed**: no response within1000ms. The correction wraps that one cold read in
the existing500ms metadata budget. Its timeout reaches the existing static
network fallback, rather than making a new cache-selection decision.

The final focused PWA suite passes **49/49**, retaining ownership, predecessor,
restart, rollback, waiting-generation and update-safety assertions. The legacy
retained-static VM needed browser-native timer globals for the newly bounded
path; those globals were supplied without changing its assertions. That initial
combined fixture run stopped before typecheck/build and is not relabeled a
passing run.

TypeScript and the default Next16.4.6 production build pass. Final production
Chromium smoke passes existing offline/update/window controls and the real
origin404 waiting-C/retained-A regression. Source remained stable through that
final build and browser run. [The correction proof](experience-readstall-correction.json)
binds source/build/log SHA256 evidence. Raw log digests identify log contents,
not credentials.

Activation metadata, ownership, predecessor/rollback rules and all native update
conditions are unchanged. No dependency, live host, IAM, mail, provider,
WordPress, installed pin or physical device changed. This does not establish
host/Android/iOS or production acceptance; production remains **NO_GO**.

New corrective interval: `2026-12-03T17:04:18Z`–`2026-12-03T17:07:49Z` (211seconds) through the
validation/documentation boundary. Earlier agent idle time is excluded;
parallel work belongs to the parent's shared UTC union.

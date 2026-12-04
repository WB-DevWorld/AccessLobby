# Round20 experience review — 4 December 2026

Reviewed unchanged main `2ef8d757799d0f64acb7ce8b6209649fc17104ce`, tree
`821cc5819e11b873939f3a8ae4f94ade5b9c71c4`. This covers the existing device and
experience package. No product source, dependency, policy or cache rule changed.
Round19 retained-asset lineage, restart/rollback and metadata-budget results were
not repeated or promoted to new acceptance.

The review followed the actual `ActionForm`, PWA lifecycle/install components,
account navigation, public recovery, identity and recorded-session screens.
The candidate concern was that `ActionForm` clears its dirty flag on `pageshow`.
A native back-forward-cache restoration might retain edited values while
clearing the warning. This was investigated before making any change.

An owned HTTP fixture compiled and mounted the actual unchanged `ActionForm`
with production React, using the installed exact-lock compiler dependency.
Chromium `158.0.8127.0` confirmed that editing and taking an ordinary document
link invokes the custom leave confirmation and then the browser's native
before-unload prompt. Dismissing the custom confirmation keeps the form and its
edited value. The [source-bound result](experience-native-form-review.json)
records those observations. These are actual component/browser events, not
manually dispatched `pageshow` or a reimplemented guard.

The browser did **not** restore back-forward cache: `pageshow.persisted` was
false, the field returned to its original value, and its native not-restored
reason was only `masked`. Therefore the proposed history defect was **not
reproduced**; native back-forward-cache coverage is **NOT RUN**. No cause for
the browser's refusal is inferred. The earlier exploratory assertion failure
was a failed test precondition, not evidence of a product failure or fix.

Two prompts on a full document navigation are an observed usability cost.
Suppressing the second without a dependable navigation boundary could weaken
the unsaved-change guard; no speculative suppression was added. Client-router
navigation, full Next rendering and authenticated API behavior were not
qualified by this component fixture. This review is not a new broad UI-suite
pass and creates no installed or physical-device acceptance.

Android/iOS installation, genuine sign-in, offline/reconnect and update journeys
on a deliberately selected installed artifact remain **NOT RUN**. The existing
physical desktop result retains its original dated artifact scope. Production
remains **NO_GO**.

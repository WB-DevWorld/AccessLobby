# Round 15 account and PWA source corrections

Relates to #48, #52 and #85. This is partial source/runtime-fixture evidence; those complete acceptance gates remain open.

Two concrete defects were reproduced against baseline `7ba0d4f42f162aef6a132c91c0077bf4b0a09609` before editing production code. Next automatically serves HEAD through the login GET handler, which previously contacted discovery and wrote a new flow cookie for a metadata request. HEAD now returns 204 without discovery, redirect or cookie writes. Deliberate native GET still creates its encrypted state/nonce/PKCE flow and carries only the existing finite validated continuation.

The PWA lifecycle previously let an optional BroadcastChannel construction denial throw out of its mount effect. An optional announcement exception also interrupted the registration continuation before the local update check. Both failures are now isolated from local worker registration, waiting-worker detection and cleanup. The existing direct worker safety protocol and all-window activation checks remain in force; no identity or private response enters the browser cache.

The focused suite first reported four passes and three failures, then seven passes after the scoped fixes. The complete web suite passes 253 tests; TypeScript and the production web build pass. Local production-Next/Chromium checks pass four new account/PWA groups, all 25 existing responsive/navigation/theme groups and all five existing account-continuation groups. The latter still identifies confirmed keyboard submission only; pointer completion is not established.

The first browser launch used the system launcher whose referenced Chromium binary is absent. Its original failed report is retained. The same fixture then passed with the already available Chromium executable. Local build dependencies were reused unchanged through symlinks, producing 27 outside-tracing-root warnings. This run establishes local built-runtime behavior, not an independently packaged standalone deployment artifact.

[Structured corrections and commands](account-pwa-corrections.json), [new production-runtime checks](account-pwa-browser.json), [existing experience checks](account-pwa-experience-browser.json), [existing continuation checks](account-pwa-continuation-browser.json) and [retained launch failure](account-pwa-browser-launch-failure.json) contain the exact results and limits.

No host, mail, external service, native IAM, owner grant, migration, runtime pin or WordPress state changed. Integrated CI/publication, native host journeys and installed-device acceptance remain separate. Production remains NO_GO.

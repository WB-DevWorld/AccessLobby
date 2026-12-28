# Installed AccessLobby PWA staging acceptance

The stable AccessLobby staging web origin is `https://accesslobby.realjanelove.com`. Use only approved staging accounts. The running API/IAM/consumer and #44 app-onboarding gates remain separate. Do not change production or the existing pilot consumer to qualify this PWA.

Start with [the exact published rollout handoff](../history/runbooks/pwa-staging-handoff-2026-09-30.md) and record results in [the installed evidence template](pwa-staging-evidence-template.md). The public PWA HTTP script verifies delivery and headers only; it does not replace the installed steps below.

For the owner, use [the plain-language device steps](pwa-owner-check.md). The credential-free **PWA staging browser qualification** workflow automates public worker/cache/offline/install checks against the explicitly selected deployed SHA. Keep installed authentication, real A→B and physical-device evidence separate; its screenshots contain public pages only.

1. Record UTC time, source SHA, actual web image digest, `/health/live` API SHA, `/sw.js` `BUILD_ID`, manifest response and target browser/device. Confirm the web runtime `GIT_SHA` is the exact image source revision. Preserve the qualified previous web image digest for rollback.
2. Deploy qualified PWA Build A at the stable origin through the normal protected Dokploy web image update. Confirm `/manifest.webmanifest`, 192/512 icons, `/offline.html` and `/sw.js` respond; worker headers are JavaScript and `no-store`; `/account` and other protected pages have `private, no-store`.
3. In Chromium, install AccessLobby from the browser, open it standalone and check name/icon. In developer tools, verify the root-scoped service worker controls the web origin and Cache Storage contains only neutral shell/icons and hashed static assets.
4. Sign in in the installed window: AccessLobby → IAM → callback → account/context. Exercise registration entry if enabled, account/context switching, a malformed callback and both **This app only** and **All connected apps** logout choices. Confirm signed-out back navigation does not reveal private content. Never paste cookies, tokens, OIDC codes or personal records into the evidence log.
5. Warm the installed app online, close it, disconnect, then launch it cold. Confirm the branded Connection required shell opens without a browser error or a stale account claim. Attempt `/account` and `/apps` offline; neither may show cached private data or accept an action. Reconnect and Retry; verify live authoritative account state and unchanged session/theme where applicable.
6. With Build A still installed, deploy separately qualified Build B to the **same origin**. Foreground/reconnect to check Update ready. No forced reload may occur on any page. Choose Update now on the account page: the same page must come back, B must take control, and the normal session and theme must survive. Confirm no cache/storage reset. Check another open tab was not forcibly reloaded.
7. Recheck existing pilot sign-in, API readiness, issuer/JWKS and IAM gateway deny paths. Record errors and bounded logs. Roll back the web image digest if needed; do not restore a database to roll back a web PWA image. A worker already installed on a device may persist, so verify forward repair at the same origin before declaring rollback recovered.
8. Repeat install, offline launch and auth/logout on Android Chrome and iOS Safari Add to Home Screen if devices are available. Otherwise record `NOT RUN` for those platforms. Record widths 360, 390, 412, 768, 1366 and 1440 CSS pixels for important tab/standalone surfaces as applicable.

## Update from any page (UPD-001, #52)

Run this with two real releases on the same address. Keep the desktop A→B results as history, not evidence for new code. The windows must have been opened on a release that already contains [UPD-001](../handoff/decisions/UPD-001.md).

1. Signed in, open three windows: My account, an organization page and a form with a few words typed in it. Install the next release.
2. Return to each window. **Update ready** must appear on all three, with no request to go home.
3. Choose **Update now** on My account. The same page must return, still signed in, with the same theme. The other two windows must not change.
4. Choose it on the form. The page must return with the typed words and the sentence that they are not saved yet.
5. Type a password, code or file on another form at the next release. The update must wait and say that something is not saved.
6. Open a new window: no message may appear.
7. Record exact old/new source and web digests, browser/OS/version, UTC time and PASS/FAIL for each step. Never clear browser storage to make this pass.

The app is PWA implementation-qualified only after CI; staging acceptance and device coverage must be recorded separately on issue #48. Build A→B on the real stable origin requires two qualified revisions and cannot be inferred from the CI smoke's local same-origin server restart.

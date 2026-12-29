# AccessLobby app checks — plain instructions

**September 30 desktop result:** the owner completed these checks on Windows: installation, sign-in, both sign-out choices, offline reopening, Retry after reconnect and a real next-version update. They passed. The update kept the signed-in session and Dark theme. [The exact release/evidence record](../qa/pwa-2026-09-30/build-b-acceptance.md) distinguishes this desktop result from Android/iPhone and additional checks still NOT RUN under [#52](https://github.com/WB-DevWorld/AccessLobby/issues/52). Keep the steps below for those devices and future regressions; no extra deployment is required just because the evidence documents merge.

The public server checks are done. The owner deployed the first PWA version and reported **23/23 public checks** and **11/11 PWA file checks** passing on September 30. The first “file not found” error came from running the commands one folder too high; moving into `code` fixed it.

The **PWA staging browser qualification** GitHub workflow checks the background worker, cache, offline pages, installation in a temporary Linux Chromium profile and screen widths without account credentials. Sign-in in an installed window and the next-version update still need a device and a protected deployment.

## Install this version on one device

1. Open **https://accesslobby.realjanelove.com** in Chrome on your computer or Android phone, or Safari on your iPhone.
2. Install it:
   - Computer Chrome: use the install icon beside the website address, or the browser menu's option to install the page as an app.
   - Android Chrome: open the three-dot menu and choose **Install app** or **Add to Home screen**.
   - iPhone Safari: tap **Share**, then **Add to Home Screen**.
3. Open **AccessLobby** from its new desktop/start-menu/home-screen icon. It should have its own app window. Sign in. You should reach your account or context chooser.
4. Close AccessLobby. Turn off Wi-Fi and mobile data, then open AccessLobby from its icon again. It should say **Connection required**. It must not show old account details as if they were still verified.
5. Turn the connection back on and press **Retry connection**. Sign in again if asked.

Report the device and browser, and what happened at steps 3–5. Keep AccessLobby installed for the update test. There is no need to inspect browser caches or paste passwords, codes or cookies into chat.

## Check sign-out in that app window

1. From your account, choose **Sign out of this app**. Return to the account page: it should ask you to sign in. Pressing **Sign in** may return you without a password because the shared session remains active.
2. Choose **Sign out of AccessLobby and supported apps**. Confirm **Sign out** on the sign-in service's page. Reopen the app and try signing in: it should ask for credentials again.

## Check the next-version update

Keep the first version installed. The release engineer must deploy the next qualified version to the same website. Reopen AccessLobby afterward. If it was still open during the update, it shows **Update ready** on whatever page you are on. Choose **Update now** there: the same page comes back in the new version, and a half-filled form is filled in again. If something could not be kept, such as a typed password, it asks you to save it first. If you see no message, the page was new already. Your normal sign-in session and display preference should survive unless the server session expired independently.

Exact release pins and technical checks are in [the rollout handoff](../history/runbooks/pwa-staging-handoff-2026-09-30.md) and [the staging runbook](pwa-staging-acceptance.md).

## Only if asked for the running web image

Copy this one command into the server terminal. It prints only the web image reference and no secrets:

```bash
docker ps -q --filter label=com.docker.compose.project=<main-staging-compose-project> --filter label=com.docker.compose.service=web | xargs -r docker inspect --format '{{.Config.Image}}'
```

Before running repository scripts on this host, enter the code folder:

```bash
cd <dokploy-compose-root>/<main-staging-compose-project>/code
```

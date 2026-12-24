# Give a server-side app its own client secret

An app's own managers can now register a public key instead, without an administrator ([DEV-003](../handoff/decisions/DEV-003.md)). Prefer that. This runbook is for an app that can only use a shared secret; the two cannot be combined, and AccessLobby refuses to replace a secret set here.

Use this before launch for an app whose own server exchanges and renews sign-ins, such as Matlao. An AccessLobby IAM administrator does it, in each environment separately. Never reuse a staging secret in production.

The secret is created on the app's server and copied only to AccessLobby's IAM. Never put it in chat, an issue, a screenshot, a commit or a report.

**Before you start**

- The app is registered, reviewed and active, and its sign-in works with PKCE.
- The realm refuses used refresh tokens: **Realm settings → Tokens → Revoke Refresh Token** is on and **Refresh Token Max Reuse** is 0.
- The app's server supports `client_secret_basic` and has a managed place for the secret. Matlao reads `ACCESSLOBBY_CLIENT_SECRET`.

**Steps.** The app gets the secret first and AccessLobby requires it last. Until step 4 AccessLobby ignores the secret the app sends, so sign-ins keep working.

1. On the app's server, generate a random secret of at least 32 bytes and store it in the app's managed settings. Nobody needs to see it on screen.
2. Tell the app's operator it is there. They restart the app's API and check sign-in and one renewal.
3. With an authenticated IAM administrator session ([private IAM access](private-iam-console.md)), read the client's current settings.
4. Update that client in one Admin API or `kcadm.sh` call: `publicClient=false`, `clientAuthenticatorType=client-secret` and `secret` read from a protected file. This accepts `client_secret_basic`. Keep everything else, including the standard flow and PKCE `S256`. Do not use the console switch: it generates a different secret. Keep the secret out of the command line and shell history.
5. Read the client back and delete the temporary file.
6. Check sign-in, one renewal and sign-out. Check that a token request without the secret is refused.
7. Record the date, environment, client ID and result. Do not record the secret.

This order was tested on local disposable 26.7.4, 26.8.2 and 26.8.4 engines. Sign-in and renewal with the secret worked before and after step 4, including a session that started before it. After step 4, requests with no secret or a wrong one got 401.

**Undo:** turn **Client authentication** off. Sign-ins keep working; then remove the secret from the app's settings.

**If the secret may have leaked:** repeat the steps with a new secret. Sign-ins fail between changing one side and the other, so choose a quiet moment.

**Limit:** the activation tool in `apps/api/src/provision-app.ts` approves public clients only. It refuses to activate or re-activate a client that has been made confidential, reporting that it differs from the approved configuration. It does not change the client.

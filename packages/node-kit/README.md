# AccessLobby sign-in for Node.js and Next.js

Sign-in, session checks and sign-out for a server-side JavaScript app. Node.js 20 or newer. One dependency, [jose](https://github.com/panva/jose).

The setup steps are in the public guide, `/developers/kits` on the AccessLobby website. This file covers what the kit does and its options.

- `@accesslobby/node-kit`: `createAccessLobby(options)`, on standard `Request` and `Response`. See [examples/server.mjs](examples/server.mjs).
- `@accesslobby/node-kit/next`: `createNextAccessLobby(options)`, which adds `handlers` for `app/auth/[step]/route.ts` and `getSession()` for server components, actions and routes.

It is not published on npm. Build it with `npm pack`, then install the file.

## What it checks

- Sign-in uses PKCE, `state` and `nonce`, held in an encrypted cookie for 10 minutes.
- Both tokens: signature, issuer, audience, expiry, client, and that they belong to the same person and sign-in.
- Entry is asked **before** `onSignIn` runs, so someone who may not enter never gets an account in your app.
- The session is checked when the person does something and 30 seconds have passed, once for all requests waiting. During an outage it holds for less than 90 seconds after the last good check, then `state` is `unavailable`.
- Sign-out accepts only a form sent from your own origin.
- Your configured `origin` is used for every address, never the request's `Host`.

## Options

| Option | |
|---|---|
| `issuer`, `api`, `clientId`, `origin` | Required. From your registration |
| `cookieSecret` | Required, at least 32 random characters. Use the same one on every process. Changing it signs everyone out |
| `privateKey` | Leave this out for now: app owners cannot register a key in AccessLobby yet. PKCS #8 PEM; the kit then proves it is your app on every token request |
| `callbackPath` | Default `/auth/callback` |
| `logoutUri`, `signedOutPath` | Default `/`. Where the person lands after signing out everywhere, or of this app only |
| `organization`, `website` | `true` and the AccessLobby website address. The kit then reads the one organization the person chose to share. It is `session.organization`, and the second value `onSignIn` receives |
| `onSignIn(person, organization)` | Find or create your user. A small returned value comes back as `session.data` |
| `onError({ kind, code, requestId, cause })` | For your log. `cause` is your own error from `onSignIn` and may hold private data; the rest is safe |
| `errorPage(error, request)` | Your own page. Use `error.status`, `error.title` and `error.detail` |

`/auth/sign-in` takes `?returnTo=/path` and `?create=1`.

## Limits

- Sessions live in the cookie. An ended session is remembered in the process that ended it, so a copied cookie could work on another process until the session runs out, about 15 minutes. Signing out everywhere ends it on all of them at the next check.
- `session.organization` is what the person chose when they signed in. A change arrives with their next sign-in, within about 15 minutes. It gives no entry and no role.
- It does not link accounts your app already has, and has no backchannel sign-out route; the session check covers that.
- Your app decides what a person may do. Signing in gives nobody a role.

Test with `node --test test/*.test.mjs`.

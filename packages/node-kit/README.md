# AccessLobby sign-in for Node.js and Next.js

Sign-in, session checks and sign-out for a server-side JavaScript app. Node.js 20 or newer. One dependency, [jose](https://github.com/panva/jose).

The setup steps are in the public guide, `/developers/kits` on the AccessLobby website. This file covers what the kit does and its options.

- `@accesslobby/node-kit`: `createAccessLobby(options)`, on standard `Request` and `Response`. See [examples/server.mjs](examples/server.mjs).
- `@accesslobby/node-kit/next`: `createNextAccessLobby(options)`, which adds `handlers` for `app/auth/[step]/route.ts` and `getSession()` for server components, actions and routes.

It is not published on npm. Build it with `npm pack`, then install the file.

## What it checks

- Sign-in uses PKCE, `state` and `nonce`, held in an encrypted cookie for 30 minutes.
- Both tokens: signature, issuer, audience, expiry, client, and that they belong to the same person and sign-in.
- Entry is asked **before** `onSignIn` runs, so someone who may not enter never gets an account in your app.
- The session is checked when the person does something and 30 seconds have passed, once for all requests waiting. During an outage it holds for less than 90 seconds after the last good check, then `state` is `unavailable`.
- Sign-out accepts only a form sent from your own origin.
- With `?fresh=1`, the signed `auth_time` must not be before the start (5 seconds allowed). Otherwise the sign-in is refused with kind `not_fresh`, before entry is asked.
- Your configured `origin` is used for every address, never the request's `Host`.

## Options

| Option | |
|---|---|
| `issuer`, `api`, `clientId`, `origin` | Required. From your registration |
| `cookieSecret` | Required, at least 32 random characters. Use the same one on every process. Changing it signs everyone out |
| `privateKey` | PKCS #8 PEM. The kit then proves it is your app on every token request. Register the public half in developer tools, under your app's keys |
| `callbackPath` | Default `/auth/callback` |
| `logoutUri`, `signedOutPath` | Default `/`. Where the person lands after signing out everywhere, or of this app only |
| `cookieName`, `cookiePath` | Default `al` and `/`. For several apps on one host name: give each its own name, and its own path such as `/shop`. `callbackPath` must be inside the path |
| `organization`, `website` | `true` and the AccessLobby website address. The kit then reads the one organization the person chose to share. It is `session.organization`, and the second value `onSignIn` receives |
| `onSignIn(person, organization, { signedInAt, fresh })` | Find or create your user. A small returned value comes back as `session.data` |
| `onError({ kind, code, requestId, cause })` | For your log. `cause` is your own error from `onSignIn` and may hold private data; the rest is safe |
| `errorPage(error, request)` | Your own page. Use `error.status`, `error.title` and `error.detail` |

`/auth/sign-in` takes `?returnTo=/path`, `?create=1` and `?fresh=1`. The last one asks for the password or passkey again, also from somebody who is signed in to AccessLobby. The page then shows the name of whoever is signed in, with a "Not you?" link for another person.

For a guest who just bought something, call `signIn(request, { email })` with `?create=1` and the address from the order. AccessLobby's page then has it filled in. Read it on your server, not from the page's address. It proves nothing: add the order to the account only if `person.emailVerified` is true and `person.email` is the order's address. A sign-in may take 30 minutes, as long as the link in the confirmation email works.

`session.signedInAt` is when the person last proved who they are, maybe for another app.

## Connect the accounts your app already has

For an app that had its own sign-in first. The person proves both accounts; the email address decides nothing. The guide `/developers/moving` has the whole plan and the table for the links.

```js
// 1. A button on a page for someone signed in the old way. `old` comes from your own session, never from the page.
const account = `${old.sessionId}:${old.userId}`;
return accessLobby.connect(request, { account, confirmPath: '/account/connect' });

// 2. The page /account/connect. Show both accounts and ask "Connect these two?"
const waiting = await accessLobby.pendingConnection(request, { account }); // null: nothing waits, offer step 1 again

// 3. The form on that page sends a POST.
return accessLobby.finishConnection(request, { account, returnTo: '/account', save: async person => {
  if (!await links.add(old.userId, person)) throw new SignInError('already_connected', 'link_exists');
  return { userId: old.userId }; // becomes session.data
} });
```

- Step 1 always asks for the password or passkey again. Entry is asked before the person comes back.
- Nothing is saved, and nobody is signed in with AccessLobby, until step 3. The answer waits 10 minutes in an encrypted cookie that works only with the same `account`. If the old session ended or another user signed in, start again.
- Step 3 accepts only a POST from your own origin, and checks that the AccessLobby session is still good.
- `save` must add the link and check both sides in one database transaction, with unique keys on the user and on the person. A second press must not fail: treat the same link as success. Write a line in your security log there.
- Someone without a link who signs in with AccessLobby reaches `onSignIn`. Ask them there whether they already have an account. Don't match by email.
- In Next.js, `getPendingConnection({ account })` does step 2 in a server component.

## Limits

- A cookie path is no wall between apps you don't trust: scripts on one host name can reach each other's pages. Give such apps their own host names.
- Sessions live in the cookie. An ended session is remembered in the process that ended it, so a copied cookie could work on another process until the session runs out, about 15 minutes. Signing out everywhere ends it on all of them at the next check.
- `session.organization` is what the person chose when they signed in. A change arrives with their next sign-in, within about 15 minutes. It gives no entry and no role.
- It has no backchannel sign-out route; the session check covers that.
- Your app decides what a person may do. Signing in gives nobody a role.

Test with `node --test test/*.test.mjs`.

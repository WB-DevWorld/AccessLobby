# AccessLobby sign-in for PHP and Laravel

Sign-in, session checks and sign-out for a PHP app. PHP 8.3 or newer. One dependency, [firebase/php-jwt](https://github.com/googleapis/php-jwt).

The setup steps are in the public guide, `/developers/kits/php` on the AccessLobby website. This file covers what the kit does and its options.

- `AccessLobby`: `handle()` answers the three `/auth` addresses in any framework, `serve()` does it for plain PHP, and `session()` gives the current person. See [examples/index.php](examples/index.php).
- `PhpSession` (the default) and `LaravelSession`: where the visitor's session is kept. For another framework, write a `SessionStore` with three small methods.

It is not published on Packagist. Install it from a copy of this repository.

## What it checks

- Sign-in uses PKCE, `state` and `nonce`, kept in the server's session for 30 minutes and accepted once.
- Both tokens: signature, issuer, audience, expiry, client, and that they belong to the same person and sign-in.
- Entry is asked **before** `onSignIn` runs, so someone who may not enter never gets an account in your app.
- The session is checked when the person does something and 30 seconds have passed. During an outage it holds for less than 90 seconds after the last good check, then `state` is `unavailable`.
- The session ID changes at sign-in and sign-out, and the old one stops working.
- Sign-out accepts only a form sent from your own origin.
- Your configured `origin` is used for every address, never the request's `Host`.

## Options

| Option | |
|---|---|
| `issuer`, `api`, `clientId`, `origin` | Required. From your registration |
| `privateKey` | PKCS #8 PEM. The kit then proves it is your app on every token request. Register the public half in developer tools, under your app's keys |
| `callbackPath` | Default `/auth/callback` |
| `logoutUri`, `signedOutPath` | Default `/`. Where the person lands after signing out everywhere, or of this app only |
| `website` | The AccessLobby website address. The kit then reads the one organization the person chose to share. It is `$session->organization`, and the second value `onSignIn` receives |
| `onSignIn(Person, ?array)` | Find or create your user. Return plain values, not objects; they come back as `$session->data` |
| `onError(SignInError)` | For your log. `kind`, `reason` and `requestId` are safe; `getPrevious()` is your own error from `onSignIn` and may hold private data |
| `errorPage(SignInError)` | Returns a `Reply` with your own page. Use `status`, `title` and `detail` |
| `store` | Where the session is kept. Default `PhpSession` |

`/auth/sign-in` takes `?returnTo=/path` and `?create=1`.

## Limits

- The session store must be on the server and shared by all your servers. Never keep it in a cookie: it holds the session receipt.
- If your app starts PHP's session itself, its cookie must be `SameSite=Lax`, `HttpOnly` and `Secure`. With `Strict`, the browser leaves it out when the person comes back from AccessLobby.
- Call `session()` before you print anything, because it may start PHP's session.
- `organization` is what the person chose when they signed in. A change arrives with their next sign-in, within about 15 minutes. It gives no entry and no role.
- It does not link accounts your app already has, and has no backchannel sign-out route; the session check covers that.
- Your app decides what a person may do. Signing in gives nobody a role.

Test with `composer install`, then `composer test` and `composer analyze`.

# AccessLobby sign-in for PHP and Laravel

Sign-in, session checks and sign-out for a PHP app. PHP 8.3 or newer. One dependency, [firebase/php-jwt](https://github.com/googleapis/php-jwt).

The setup steps are in the public guide, `/developers/kits/php` on the AccessLobby website. This file covers what the kit does and its options.

- `AccessLobby`: `handle()` answers the three `/auth` addresses in any framework, `serve()` does it for plain PHP, and `session()` gives the current person. See [examples/index.php](examples/index.php).
- `PhpSession` (the default) and `LaravelSession`: where the visitor's session is kept. For another framework, write a `SessionStore` with three small methods.

It is not published on Packagist. Install it from a copy of this repository.

## What it checks

- Sign-in uses PKCE, `state` and `nonce`, kept in the server's session for 30 minutes and accepted once. The names in that session include your client ID, so two apps never read each other's.
- Both tokens: signature, issuer, audience, expiry, client, and that they belong to the same person and sign-in.
- Entry is asked **before** `onSignIn` runs, so someone who may not enter never gets an account in your app.
- The session is checked when the person does something and 30 seconds have passed. During an outage it holds for less than 90 seconds after the last good check, then `state` is `unavailable`.
- The session ID changes at sign-in and sign-out, and the old one stops working.
- With `?fresh=1`, the signed `auth_time` must not be before the start (5 seconds allowed). Otherwise the sign-in is refused with kind `not_fresh`, before entry is asked.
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
| `onSignIn(Person, ?array, array)` | The third value has `signedInAt` and `fresh`. Find or create your user. Return plain values, not objects; they come back as `$session->data` |
| `onError(SignInError)` | For your log. `kind`, `reason` and `requestId` are safe; `getPrevious()` is your own error from `onSignIn` and may hold private data |
| `errorPage(SignInError)` | Returns a `Reply` with your own page. Use `status`, `title` and `detail` |
| `store` | Where the session is kept. Default `PhpSession`. For several apps on one host name: `new PhpSession(name: 'shop', path: '/shop')`, with `callbackPath` inside that path |

`/auth/sign-in` takes `?returnTo=/path`, `?create=1` and `?fresh=1`. The last one asks for the password or passkey again. The page then shows the name of whoever is signed in, with a "Not you?" link for another person. `$session->signedInAt` is when the person last proved who they are, maybe for another app.

For a guest who just bought something, call `signIn(['create' => '1'], $email)` with the address from the order. It is only filled in and proves nothing: add the order to the account only if `$person->emailVerified` is true and `$person->email` is the order's address.

## Connect the accounts your app already has

For an app that had its own sign-in first. The person proves both accounts; the email address decides nothing. The guide `/developers/moving` has the whole plan and the table for the links.

```php
// 1. A button on a page for someone signed in the old way. The values come from your own session, never from the page.
$account = "$oldSessionId:$oldUserId";
$accessLobby->connect($account, '/account/connect')->send();

// 2. The page /account/connect. Show both accounts and ask "Connect these two?"
$waiting = $accessLobby->pendingConnection($account); // null: nothing waits, offer step 1 again

// 3. The form on that page sends a POST.
$accessLobby->finishConnection($_SERVER['REQUEST_METHOD'], $_SERVER['HTTP_ORIGIN'] ?? null, $account, function (Person $person) use ($links, $oldUserId): array {
    if (!$links->add($oldUserId, $person)) throw new SignInError('already_connected', 'link_exists');
    return ['userId' => $oldUserId]; // becomes $session->data
}, '/account')->send();
```

- Step 1 always asks for the password or passkey again. Entry is asked before the person comes back.
- Nothing is saved, and nobody is signed in with AccessLobby, until step 3. The answer waits 10 minutes in the server's session and works only with the same `account`. If the old session ended or another user signed in, start again.
- Step 3 accepts only a POST from your own origin, and checks that the AccessLobby session is still good.
- `save` must add the link and check both sides in one database transaction, with unique keys on the user and on the person. Treat the same link as success. Write a line in your security log there.
- Someone without a link who signs in with AccessLobby reaches `onSignIn`. Ask them whether they already have an account. Don't match by email.

## Limits

- The session store must be on the server and shared by all your servers. Never keep it in a cookie: it holds the session receipt.
- If your app starts PHP's session itself, its cookie must be `SameSite=Lax`, `HttpOnly` and `Secure`. With `Strict`, the browser leaves it out when the person comes back from AccessLobby.
- Call `session()` before you print anything, because it may start PHP's session.
- `organization` is what the person chose when they signed in. A change arrives with their next sign-in, within about 15 minutes. It gives no entry and no role.
- It has no backchannel sign-out route; the session check covers that.
- Your app decides what a person may do. Signing in gives nobody a role.

Test with `composer install`, then `composer test` and `composer analyze`.

# AccessLobby sign-in for Python

Sign-in, session checks and sign-out for a Python web app. Python 3.11 or newer. One dependency, [PyJWT](https://github.com/jpadilla/pyjwt) with its `crypto` extra.

The setup steps are in the public guide, `/developers/kits/python` on the AccessLobby website. This file covers what the kit does and its options.

- `accesslobby_kit.AccessLobby`: `handle()` answers the three `/auth` addresses in any framework and `session()` gives the current person.
- `accesslobby_kit.flask`, `.django` and `.fastapi`: the routes for each framework, a few lines each. See [examples/app.py](examples/app.py).

It is not published on PyPI. Install it from this repository.

## What it checks

- Sign-in uses PKCE, `state` and `nonce`, held in an encrypted cookie for 30 minutes.
- Both tokens: signature, issuer, audience, expiry, client, and that they belong to the same person and sign-in.
- Entry is asked **before** `on_sign_in` runs, so someone who may not enter never gets an account in your app.
- The session is checked when the person does something and 30 seconds have passed, once for all requests waiting in a process. During an outage it holds for less than 90 seconds after the last good check, then `state` is `unavailable`.
- Sign-out accepts only a form sent from your own origin. Django's own CSRF check stays on as well.
- Your configured `origin` is used for every address, never the request's `Host`.

## Options

| Option | |
|---|---|
| `issuer`, `api`, `client_id`, `origin` | Required. From your registration |
| `cookie_secret` | Required, at least 32 random characters. Use the same one on every process. Changing it signs everyone out |
| `private_key` | PKCS #8 PEM. The kit then proves it is your app on every token request. Register the public half in developer tools, under your app's keys |
| `callback_path` | Default `/auth/callback`. The framework helpers use the default |
| `logout_uri`, `signed_out_path` | Default `/`. Where the person lands after signing out everywhere, or of this app only |
| `website` | The AccessLobby website address. The kit then reads the one organization the person chose to share. It is `session.organization`, and the second value `on_sign_in` receives |
| `on_sign_in(person, organization)` | Find or create your user. A small returned value that fits in JSON comes back as `session.data` |
| `on_error(error)` | For your log. `kind`, `code` and `request_id` are safe; `__cause__` is your own error from `on_sign_in` and may hold private data |
| `error_page(error)` | The HTML of your own page. Use `status`, `title` and `detail` |

`/auth/sign-in` takes `?returnTo=/path` and `?create=1`.

## Limits

- `session()` waits for AccessLobby about once in 30 seconds. In async code, call it from a plain `def` function or a thread.
- Sessions live in the cookie. An ended session is remembered in the process that ended it, so a copied cookie could work on another process until the session runs out, about 15 minutes. Signing out everywhere ends it on all of them at the next check.
- `session.organization` is what the person chose when they signed in. A change arrives with their next sign-in, within about 15 minutes. It gives no entry and no role.
- It does not link accounts your app already has, and has no backchannel sign-out route; the session check covers that.
- Your app decides what a person may do. Signing in gives nobody a role.

Test with `pip install -r requirements-test.txt -e .`, then `python -m unittest discover -s tests` and `mypy --strict src`.

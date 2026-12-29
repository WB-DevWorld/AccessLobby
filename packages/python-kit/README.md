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
- With `?fresh=1`, the signed `auth_time` must not be before the start (5 seconds allowed). Otherwise the sign-in is refused with kind `not_fresh`, before entry is asked.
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
| `cookie_name`, `cookie_path` | Default `al` and `/`. For several apps on one host name: give each its own name, and its own path such as `/shop`. `callback_path` must be inside the path; give the framework helper the same prefix |
| `on_sign_in(person, organization)` | Find or create your user. A small returned value that fits in JSON comes back as `session.data` |
| `on_error(error)` | For your log. `kind`, `code` and `request_id` are safe; `__cause__` is your own error from `on_sign_in` and may hold private data |
| `error_page(error)` | The HTML of your own page. Use `status`, `title` and `detail` |

`/auth/sign-in` takes `?returnTo=/path`, `?create=1` and `?fresh=1`. The last one asks for the password or passkey again. The page then shows the name of whoever is signed in, with a "Not you?" link for another person. `session.signed_in_at` is when the person last proved who they are, maybe for another app.

For a guest who just bought something, call `sign_in("create=1", email)` with the address from the order. It is only filled in and proves nothing: add the order to the account only if `person.email_verified` is true and `person.email` is the order's address.

## Connect the accounts your app already has

For an app that had its own sign-in first. The person proves both accounts; the email address decides nothing. The guide `/developers/moving` has the whole plan and the table for the links.

```python
from accesslobby_kit.flask import to_response  # or .django, .fastapi

# 1. A button on a page for someone signed in the old way. The values come from your own session, never from the page.
account = f"{old.session_id}:{old.user_id}"
return to_response(kit.connect(account, "/account/connect"))

# 2. The page /account/connect. Show both accounts and ask "Connect these two?"
waiting = kit.pending_connection(request.cookies, account)  # None: nothing waits, offer step 1 again

# 3. The form on that page sends a POST.
def save(person):
    if not links.add(old.user_id, person):
        raise SignInError("already_connected", "link_exists")
    return {"user_id": old.user_id}  # becomes session.data

return to_response(kit.finish_connection(request.method, request.cookies, request.headers.get("Origin"), account, save, "/account"))
```

- Step 1 always asks for the password or passkey again. Entry is asked before the person comes back.
- Nothing is saved, and nobody is signed in with AccessLobby, until step 3. The answer waits 10 minutes in an encrypted cookie and works only with the same `account`. If the old session ended or another user signed in, start again.
- Step 3 accepts only a POST from your own origin, and checks that the AccessLobby session is still good.
- `save` must add the link and check both sides in one database transaction, with unique keys on the user and on the person. Treat the same link as success. Write a line in your security log there.
- Someone without a link who signs in with AccessLobby reaches `on_sign_in`. Ask them whether they already have an account. Don't match by email.

## Limits

- `session()` waits for AccessLobby about once in 30 seconds. In async code, call it from a plain `def` function or a thread.
- Sessions live in the cookie. An ended session is remembered in the process that ended it, so a copied cookie could work on another process until the session runs out, about 15 minutes. Signing out everywhere ends it on all of them at the next check.
- `session.organization` is what the person chose when they signed in. A change arrives with their next sign-in, within about 15 minutes. It gives no entry and no role.
- It has no backchannel sign-out route; the session check covers that.
- Your app decides what a person may do. Signing in gives nobody a role.

Test with `pip install -r requirements-test.txt -e .`, then `python -m unittest discover -s tests` and `mypy --strict src`.

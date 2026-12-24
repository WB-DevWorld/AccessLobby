"""A whole app with AccessLobby sign-in, on Flask."""
import logging
import os
from pathlib import Path

from accesslobby_kit import AccessLobby
from accesslobby_kit.flask import accesslobby_blueprint
from flask import Flask, request

key_file = os.environ.get("ACCESSLOBBY_PRIVATE_KEY_FILE")
kit = AccessLobby(
    issuer=os.environ["ACCESSLOBBY_ISSUER"], api=os.environ["ACCESSLOBBY_API"], client_id=os.environ["ACCESSLOBBY_CLIENT_ID"],
    origin=os.environ["APP_ORIGIN"], cookie_secret=os.environ["COOKIE_SECRET"], private_key=Path(key_file).read_text() if key_file else None,
    on_error=lambda error: logging.warning("sign_in %s %s %s", error.kind, error.code, error.request_id),
)
app = Flask(__name__)
app.register_blueprint(accesslobby_blueprint(kit))


@app.get("/")
def home():
    session = kit.session(request.cookies)
    if session.state == "unavailable":
        return page("<h1>Please try again soon</h1><p>We could not check your sign-in.</p>"), 503
    if session.person is None:
        return page('<h1>Welcome</h1><p><a href="/auth/sign-in">Sign in with AccessLobby</a></p>')
    # Your own rules decide what this person may do. Signing in gives them no role.
    return page(f"""<h1>Signed in</h1><p>Your ID here: <code>{session.person.id}</code></p>
        <form method="post" action="/auth/sign-out"><button>Sign out of this app</button> <button name="everywhere" value="1">Sign out of AccessLobby too</button></form>""")


def page(body):
    return f'<!doctype html><html lang="en"><meta charset="utf-8"><title>Example</title><main>{body}</main></html>'


@app.after_request
def private(response):
    response.headers.setdefault("Cache-Control", "no-store")
    return response

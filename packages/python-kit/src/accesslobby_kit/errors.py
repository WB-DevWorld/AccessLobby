"""What can go wrong at sign-in, and what to tell the person."""
from __future__ import annotations

import re
from typing import Any

# By kind: status, title and text. The kind separates "no access" from "try again".
OUTCOMES = {
    "denied": (403, "You do not have access yet", "You are signed in to AccessLobby, but this app has not let you in. Ask the people who run it."),
    "suspended": (403, "Your AccessLobby account is suspended", "You cannot sign in to this app for now. Contact AccessLobby support."),
    "signup_closed": (403, "This app is not taking new members", "You are signed in to AccessLobby, but sign-up for this app is closed."),
    "ended": (401, "Your sign-in ended", "It ended before we could finish. Please sign in again."),
    "expired": (400, "This sign-in took too long", "It was already finished, or it was open too long. Please sign in again."),
    "cancelled": (400, "Sign-in was not finished", "Nothing was changed. You can try again."),
    "not_fresh": (400, "Please sign in once more", "This page needs you to enter your password or use your passkey again. Go back and try once more."),
    "already_connected": (409, "That account is already connected", "One of these two accounts is connected to a different one. Nothing was changed. Sign in with the other account, or ask the people who run this app."),
    "busy": (429, "Too many tries", "Please wait a minute, then try again."),
    "unavailable": (503, "Sign-in is not available right now", "We could not reach the sign-in service. This does not affect your access. Please try again soon."),
    "signed_in_elsewhere": (503, "You are signed out of this app only", "We could not reach AccessLobby, so other apps in this browser may still be signed in. Open AccessLobby and sign out there."),
    "setup": (500, "This app’s sign-in is not set up correctly", "Please tell the people who run this app."),
}
REFUSALS = {
    "application_entry_denied": "denied", "application_unavailable": "setup", "application_signup_closed": "signup_closed", "identity_suspended": "suspended",
    "invalid_peer_session": "denied", "unauthorized": "setup", "session_ended": "ended", "missing_session": "setup",
    "session_receipt_limit": "busy", "request_budget_exceeded": "busy", "session_receipt_unavailable": "setup",
}


class SignInError(Exception):
    """``kind`` is one of the outcomes above; ``code`` is a fixed reason that is safe to log.

    ``__cause__`` is your own error from ``on_sign_in`` or ``save``, if there was one. It may hold private data.
    """

    def __init__(self, kind: str, code: str, request_id: str | None = None) -> None:
        super().__init__(f"Sign-in {kind}: {code}")
        self.kind, self.code, self.request_id = kind, code, request_id
        self.status, self.title, self.detail = OUTCOMES[kind]

    @classmethod
    def from_api(cls, status: int, body: dict[str, Any]) -> SignInError:
        error, request_id = body.get("error"), body.get("requestId")
        code = error if isinstance(error, str) and re.fullmatch(r"[a-z_]{1,64}", error) else "unexpected_reply"
        known = request_id if isinstance(request_id, str) and re.fullmatch(r"[A-Za-z0-9_-]{1,80}", request_id) else None
        return cls("unavailable" if status >= 500 else REFUSALS.get(code) or ("busy" if status == 429 else "setup"), code, known)

    def page(self) -> str:
        request_id = f"<p>Request ID: <code>{self.request_id}</code></p>" if self.request_id else ""
        return f"""<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>{self.title}</title>
<style>:root{{color-scheme:light dark}}body{{font:1rem/1.6 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1.25rem}}a{{display:inline-block;padding:.6rem 0}}</style>
<main><h1>{self.title}</h1><p>{self.detail}</p>{request_id}<p><a href="/">Go to the start page</a></p></main></html>"""

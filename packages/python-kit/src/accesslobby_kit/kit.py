"""AccessLobby sign-in for a Python server (DEV-008).

It keeps no tokens: after the checks, the browser holds one encrypted, HttpOnly
cookie with the person's ID and the session receipt.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time
import urllib.error
import urllib.request
from collections import OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from typing import Any
from urllib.parse import parse_qs, urlencode, urlsplit

import jwt
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.serialization import load_pem_private_key

from .errors import SignInError

UUID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.IGNORECASE)
FLOW_SECONDS, CONNECT_SECONDS, LONGEST_CHECK, LONGEST_GRACE, RETRY_SECONDS, KEYS_SECONDS, COOKIE_LIMIT, LARGEST_REPLY = 1800, 600, 30, 90, 15, 300, 4000, 65_536

#: Method, address, headers, body and seconds in; status and body out.
Http = Callable[[str, str, Mapping[str, str], "bytes | None", int], "tuple[int, bytes]"]


@dataclass(frozen=True)
class Person:
    """``id`` is the lasting ID. Store it with ``issuer`` and ``subject``; never match people by email."""

    id: str
    issuer: str
    subject: str
    email: str | None
    email_verified: bool
    name: str | None


@dataclass(frozen=True)
class Session:
    """``state`` is ``active``, ``signed-out`` or ``unavailable``. For ``unavailable``, say "try again", never "no access"."""

    state: str
    person: Person | None = None
    #: What ``on_sign_in`` returned.
    data: Any = None
    #: Only with the ``website`` option, as it was at sign-in.
    organization: dict[str, Any] | None = None
    expires_at: datetime | None = None
    #: When the person last entered a password or used a passkey, maybe for another app.
    signed_in_at: datetime | None = None


@dataclass(frozen=True)
class PendingConnection:
    """Who waits to be connected to an account your app already has. Nothing is saved yet."""

    person: Person
    expires_at: datetime


@dataclass(frozen=True)
class Reply:
    """An answer for your framework to send. ``headers`` can hold ``Set-Cookie`` more than once."""

    status: int
    headers: list[tuple[str, str]] = field(default_factory=list)
    body: str = ""


@dataclass
class _Check:
    """What this process knows about one receipt."""

    checked_at: float
    tried_at: float = float("-inf")
    ended: bool = False
    asking: threading.Lock = field(default_factory=threading.Lock)


def local_path(value: object) -> str:
    """The path itself when it stays on this app, otherwise "/". Anything else could send the person to another site."""
    if not isinstance(value, str) or len(value) > 1000 or not re.fullmatch(r"/(?![/\\])[^\\\x00-\x20\x7f]*", value):
        return "/"
    # A browser resolves dots, and "/..//other.example" would become "//other.example".
    return "/" if re.match(r"[^?#]*(//|/\.{1,2}(/|$|[?#])|%2e)", value, re.IGNORECASE) else value


def _origin_of(value: str) -> str:
    url = urlsplit(value)
    port = "" if url.port in (None, {"https": 443, "http": 80}.get(url.scheme)) else f":{url.port}"
    return f"{url.scheme}://{(url.hostname or '').lower()}{port}"


def _address(value: object, name: str, origin_only: bool = False) -> str:
    problem = ValueError(f"AccessLobby: {name} must be an https address{' with no path' if origin_only else ''}")
    if not isinstance(value, str) or re.search(r"[\s\\]", value):
        raise problem
    url = urlsplit(value)
    safe = url.scheme == "https" or (url.scheme == "http" and url.hostname in ("localhost", "127.0.0.1"))
    if not safe or not url.hostname or "@" in url.netloc or "?" in value or "#" in value or (origin_only and url.path not in ("", "/")):
        raise problem
    return _origin_of(value) if origin_only else value.rstrip("/")


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *_: Any) -> None:
        return None


_opener = urllib.request.build_opener(_NoRedirect)


def _http(method: str, url: str, headers: Mapping[str, str], body: bytes | None, seconds: int) -> tuple[int, bytes]:
    request = urllib.request.Request(url, data=body, headers=dict(headers), method=method)
    try:
        with _opener.open(request, timeout=seconds) as response:
            return response.status, response.read(LARGEST_REPLY + 1)
    except urllib.error.HTTPError as refusal:
        with refusal:
            return refusal.code, refusal.read(LARGEST_REPLY + 1)


def _base64url(value: bytes) -> str:
    return base64.urlsafe_b64encode(value).rstrip(b"=").decode()


def _positive(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and value > 0


def _record(value: object) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


class AccessLobby:
    """Make one for the whole app. It is safe to use from several threads.

    ``cookie_secret``: at least 32 random characters, the same on every process. Changing it signs everyone out.
    ``private_key``: PKCS #8 PEM of the key registered in developer tools.
    ``logout_uri``: the registered sign-out return address, if it is not ``origin`` and "/".
    ``website``: the AccessLobby website. Set it to read the one organization the person chose to share.
    ``cookie_name``, ``cookie_path``: for several apps on one host name, give each its own, for example ``shop`` and ``/shop``.
    ``on_sign_in(person, organization)``: find or create your user. A small returned value comes back as ``session.data``.
    ``on_error(error)``: for your log. ``kind``, ``code`` and ``request_id`` are safe; ``__cause__`` may not be.
    ``error_page(error)``: the HTML of your own page.
    """

    def __init__(
        self, *, issuer: str, api: str, client_id: str, origin: str, cookie_secret: str, private_key: str | None = None,
        callback_path: str = "/auth/callback", logout_uri: str | None = None, signed_out_path: str = "/", website: str | None = None,
        cookie_name: str = "al", cookie_path: str = "/",
        on_sign_in: Callable[[Person, dict[str, Any] | None], Any] | None = None, on_error: Callable[[SignInError], Any] | None = None,
        error_page: Callable[[SignInError], str] | None = None, http: Http = _http, now: Callable[[], float] = time.time,
    ) -> None:
        self._issuer, self._api, self._origin = _address(issuer, "issuer"), _address(api, "api", True), _address(origin, "origin", True)
        self._website = None if website is None else _address(website, "website", True)
        if not isinstance(client_id, str) or not re.fullmatch(r"[a-z0-9_-]{1,80}", client_id):
            raise ValueError("AccessLobby: client_id is missing or malformed")
        if not isinstance(cookie_secret, str) or len(cookie_secret) < 32:
            raise ValueError("AccessLobby: cookie_secret must be a random value of at least 32 characters")
        for name, path in (("callback_path", callback_path), ("signed_out_path", signed_out_path)):
            if local_path(path) != path:
                raise ValueError(f"AccessLobby: {name} must be a path")
        if not isinstance(cookie_name, str) or not re.fullmatch(r"[a-z0-9_-]{1,40}", cookie_name):
            raise ValueError("AccessLobby: cookie_name must be 1 to 40 small letters, digits, '-' or '_'")
        if cookie_path != "/" and (local_path(cookie_path) != cookie_path or re.search(r"[;,?#]|/$", cookie_path)):
            raise ValueError("AccessLobby: cookie_path must be a path with no slash at the end")
        self._cookie_path = cookie_path
        if not self._inside(callback_path):
            raise ValueError("AccessLobby: callback_path must be inside cookie_path")
        self._client_id, self._private_key, self._redirect_uri = client_id, private_key, self._origin + callback_path
        self._logout_uri, self._signed_out = logout_uri or f"{self._origin}/", self._origin + signed_out_path
        self._on_sign_in, self._on_error, self._error_page, self._http, self._now = on_sign_in, on_error, error_page, http, now
        self._cipher = AESGCM(hashlib.sha256(f"accesslobby-python-kit:{cookie_secret}".encode()).digest())
        self._secure = self._origin.startswith("https:")
        # Browsers accept the stricter __Host- name only for the whole host.
        prefix = "" if not self._secure else "__Host-" if cookie_path == "/" else "__Secure-"
        self.session_cookie, self._flow_cookie, self._connect_cookie = (f"{prefix}{cookie_name}-{kind}" for kind in ("session", "flow", "connect"))
        self._lock = threading.Lock()
        self._checks: OrderedDict[str, _Check] = OrderedDict()
        self._discovered: tuple[float, dict[str, str]] | None = None
        self._keys: tuple[float, list[jwt.PyJWK]] | None = None

    # ---- The three addresses ----

    def handle(self, step: str, method: str, query: str, cookies: Mapping[str, str], origin: str | None = None, form: Mapping[str, Any] | None = None) -> Reply:
        """Answer ``/auth/<step>``: ``sign-in``, ``callback`` or ``sign-out``. ``query`` is the raw query string."""
        if step == "sign-in" and method == "GET":
            return self.sign_in(query)
        if step == "callback" and method == "GET":
            return self.callback(query, cookies)
        if step == "sign-out":
            return self.sign_out(method, cookies, origin, form or {})
        return Reply(404, [("Content-Type", "text/plain")], "Not found")

    def sign_in(self, query: str = "", email: str | None = None) -> Reply:
        """Send the person to AccessLobby. ``returnTo=/path`` brings them back there; ``create=1`` opens "Create account";
        ``fresh=1`` asks for the password or passkey again, before a sensitive step.

        ``email`` fills in the address, for a shopper who already typed it. It proves nothing. Take it from your server, never from the page's address.
        """
        try:
            wanted = parse_qs(query)
            extra = {"prompt": "create"} if wanted.get("create") == ["1"] else {}
            if isinstance(email, str) and len(email) <= 254 and re.fullmatch(r"[^\s@]+@[^\s@]+", email):
                extra["login_hint"] = email
            return self._begin({"return_to": local_path(wanted.get("returnTo", ["/"])[0])}, wanted.get("fresh") == ["1"], extra)
        except Exception as error:
            return self._failed(error)

    def callback(self, query: str, cookies: Mapping[str, str]) -> Reply:
        """The registered callback address. Checks everything, then starts the session."""
        try:
            return self._finish(parse_qs(query, keep_blank_values=True), cookies)
        except Exception as error:
            return self._failed(error)

    def sign_out(self, method: str, cookies: Mapping[str, str], origin: str | None, form: Mapping[str, Any]) -> Reply:
        """POST only. Ends the session in this app; with the form field ``everywhere=1``, the AccessLobby sign-in in this browser too."""
        refused = self._not_our_form(method, origin)
        if refused:
            return refused
        clear, claims = [self._cookie(self.session_cookie, "", 0)], self._open("session", cookies.get(self.session_cookie))
        if claims:
            self._known(claims).ended = True
        if form.get("everywhere") != "1":
            return self._redirect(self._signed_out, clear)
        try:
            endpoint = self._discover()["end_session_endpoint"]
            if claims:
                try:
                    self._ask("POST", "/v1/peer-sessions/end", self._receipt_headers(claims))
                except SignInError as error:
                    if error.code != "invalid_peer_session":  # Otherwise it had already ended.
                        raise
            return self._redirect(self._with_query(endpoint, {"client_id": self._client_id, "post_logout_redirect_uri": self._logout_uri}), clear)
        except Exception:
            return self._failed(SignInError("signed_in_elsewhere", "shared_sign_out_unavailable"), clear)

    # ---- The session ----

    def session(self, cookies: Mapping[str, str]) -> Session:
        """``active`` (with person and data), ``signed-out``, or ``unavailable``. It may ask AccessLobby, so do not call it on an event loop."""
        claims = self._open("session", cookies.get(self.session_cookie))
        state = self._state(claims)
        if not claims or state != "active":
            return Session(state)
        organization = None if self._website is None else claims.get("organization") or {"state": "unavailable"}
        return Session("active", Person(**claims["person"]), claims["data"], organization, self._time(claims["exp"]), self._time(claims.get("signed_in_at")))

    # ---- Connecting an account your app already has ----

    def connect(self, account: str, confirm_path: str) -> Reply:
        """Start connecting. Call it only for a person who is signed in the old way. AccessLobby asks for the password or
        passkey again, and the person comes back to ``confirm_path``, your page that shows both accounts.

        ``account`` names that sign-in in your app: its session ID and user ID together. It must be the same at every step, and never come from the page.
        """
        mark = self._mark(account)
        if local_path(confirm_path) != confirm_path or not self._inside(confirm_path):
            raise ValueError("AccessLobby: confirm_path must be a path, inside cookie_path")
        try:
            return self._begin({"return_to": confirm_path, "account": mark}, True)
        except Exception as error:
            return self._failed(error)

    def pending_connection(self, cookies: Mapping[str, str], account: str) -> PendingConnection | None:
        """For your page at ``confirm_path``: show this person beside your own account, and ask. ``None`` when nothing waits for this account."""
        claims = self._waiting(cookies, account)
        return PendingConnection(Person(**claims["person"]), datetime.fromtimestamp(claims["exp"], timezone.utc)) if claims else None

    def finish_connection(self, method: str, cookies: Mapping[str, str], origin: str | None, account: str, save: Callable[[Person], Any], return_to: str = "/") -> Reply:
        """POST only, from your own page: the person said yes. They are then signed in with AccessLobby.

        ``save(person)`` stores the link in one transaction. It raises ``SignInError("already_connected", "your_reason")`` when either
        side has another link. What it returns comes back as ``session.data``. It may ask AccessLobby, so do not call this on an event loop.
        """
        refused = self._not_our_form(method, origin)
        if refused:
            return refused
        claims = self._waiting(cookies, account)
        try:
            if not claims:
                raise SignInError("expired", "connection_not_waiting")
            state = self._state(claims)
            if state != "active":
                raise SignInError("unavailable", "api_unavailable") if state == "unavailable" else SignInError("ended", "session_ended")
            data = save(Person(**claims["person"]))
            held = {name: value for name, value in claims.items() if name not in ("account", "session_until", "exp")}
            return self._start({**held, "data": data}, claims["session_until"], return_to, self._connect_cookie)
        except Exception as error:
            return self._failed(error)

    # ---- Inside ----

    def _inside(self, path: str) -> bool:
        return self._cookie_path == "/" or path.startswith(f"{self._cookie_path}/")

    @staticmethod
    def _time(seconds: float | None) -> datetime | None:
        return None if seconds is None else datetime.fromtimestamp(seconds, timezone.utc)

    @staticmethod
    def _mark(account: str) -> str:
        """Without it, one person could finish what another one started in the same browser."""
        if not isinstance(account, str) or not 1 <= len(account) <= 1000:
            raise ValueError("AccessLobby: account must name the current sign-in in your app, for example its session ID and user ID")
        return hashlib.sha256(account.encode()).hexdigest()

    def _waiting(self, cookies: Mapping[str, str], account: str) -> dict[str, Any] | None:
        mark, claims = self._mark(account), self._open("connect", cookies.get(self._connect_cookie))
        return claims if claims and hmac.compare_digest(claims["account"], mark) else None

    def _not_our_form(self, method: str, origin: str | None) -> Reply | None:
        if method != "POST":
            return Reply(405, [("Allow", "POST"), ("Content-Type", "text/plain")], "Method not allowed")
        return None if origin == self._origin else Reply(403, [("Content-Type", "text/plain")], "Origin rejected")

    def _begin(self, kept: dict[str, Any], fresh: bool, extra: Mapping[str, str] | None = None) -> Reply:
        """``fresh`` asks for the password or passkey again. A new account is a fresh sign-in by itself."""
        flow = {"state": secrets.token_urlsafe(32), "nonce": secrets.token_urlsafe(32), "verifier": secrets.token_urlsafe(32), **kept, **({"fresh_from": int(self._now())} if fresh else {})}
        values = {"response_type": "code", "client_id": self._client_id, "redirect_uri": self._redirect_uri, "scope": "openid profile email",
                  "state": flow["state"], "nonce": flow["nonce"], "code_challenge": _base64url(hashlib.sha256(flow["verifier"].encode()).digest()), "code_challenge_method": "S256",
                  **({"prompt": "login", "max_age": "0"} if fresh else {}), **(extra or {})}
        endpoint = self._discover()["authorization_endpoint"]
        return self._redirect(self._with_query(endpoint, values), [self._cookie(self._flow_cookie, self._seal("flow", flow, self._now() + FLOW_SECONDS), FLOW_SECONDS)])

    def _sealed(self, kind: str, claims: dict[str, Any], expires: float) -> str:
        value = self._seal(kind, claims, expires)
        if len(value) > COOKIE_LIMIT:
            raise SignInError("setup", "session_data_too_large")
        return value

    def _start(self, held: dict[str, Any], expires: int, return_to: str, used: str) -> Reply:
        """Start the session and drop the ``used`` cookie that led to it."""
        return self._redirect(self._origin + local_path(return_to),
                              [self._cookie(self.session_cookie, self._sealed("session", held, expires), max(1, int(expires - self._now()))), self._cookie(used, "", 0)])

    def _state(self, claims: dict[str, Any] | None) -> str:
        """Does AccessLobby still stand behind it?"""
        if not claims:
            return "signed-out"
        known = self._known(claims)
        if self._due(claims, known):
            # One question for each receipt at a time. The others wait for its answer.
            with known.asking:
                if self._due(claims, known):
                    started = self._now()
                    try:
                        reply = self._ask("POST", "/v1/peer-sessions/status", self._receipt_headers(claims))
                        if reply.get("contract") == "accesslobby.peer-session.v0.1":
                            # The time spent waiting for the answer counts against the session, never for it.
                            if reply.get("active") is True:
                                known.checked_at = started
                            elif reply.get("active") is False:
                                known.ended = True
                    except SignInError as error:
                        # Otherwise an outage: only the remaining grace applies.
                        if error.code == "invalid_peer_session":
                            known.ended = True
                    if known.checked_at != started:
                        # No good answer: the next requests do not wait for one as well.
                        known.tried_at = self._now()
        now = self._now()
        if known.ended or now >= claims["exp"]:
            return "signed-out"
        if not 0 <= now - known.checked_at < claims["grace"]:
            return "unavailable"
        return "active"

    def _due(self, claims: dict[str, Any], known: _Check) -> bool:
        at = self._now()
        return not known.ended and not 0 <= at - known.checked_at < claims["check"] and at - known.tried_at >= min(RETRY_SECONDS, claims["check"])

    def _known(self, claims: dict[str, Any]) -> _Check:
        name = hashlib.sha256(claims["receipt"].encode()).hexdigest()
        with self._lock:
            known = self._checks.get(name)
            if known is None:
                while len(self._checks) >= 10_000:
                    self._checks.popitem(last=False)
                known = self._checks[name] = _Check(claims["checked_at"])
            return known

    def _finish(self, query: dict[str, list[str]], cookies: Mapping[str, str]) -> Reply:
        def one(name: str) -> str:
            values = query.get(name, [])
            return values[0] if len(values) == 1 else ""

        flow = self._open("flow", cookies.get(self._flow_cookie))
        if not flow or not hmac.compare_digest(one("state").encode(), flow["state"].encode()):
            raise SignInError("expired", "state_mismatch")
        if "error" in query:
            raise SignInError("unavailable" if one("error") in ("temporarily_unavailable", "server_error") else "cancelled", "authorization_refused")
        if not one("code") or ("iss" in query and one("iss") != self._issuer):
            raise SignInError("expired", "callback_malformed")
        identity, access, token = self._exchange(one("code"), flow)

        # Entry first: someone who may not enter must leave no account behind here.
        bearer = {"Authorization": f"Bearer {token}"}
        entry = self._ask("GET", "/v1/application-entry", bearer)
        if entry.get("contract") != "accesslobby.app-entry.v0.1" or entry.get("clientId") != self._client_id or entry.get("admitted") is not True:
            raise SignInError("unavailable", "entry_malformed")
        asked_at = self._now()
        me = self._ask("GET", "/v1/me", {**bearer, "X-AccessLobby-Session-Receipt": "1"})
        found, peer = _record(me.get("person")), _record(me.get("peerSession"))
        person_id, receipt, expires = found.get("id"), peer.get("receipt"), peer.get("expiresAt")
        if (me.get("contract") != "accesslobby.identity.v0.1" or found.get("status") != "active" or not isinstance(person_id, str) or not UUID.fullmatch(person_id)
                or peer.get("contract") != "accesslobby.peer-session.v0.1" or not isinstance(receipt, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", receipt)
                or type(expires) is not int or not self._now() < expires <= access["exp"] or not _positive(peer.get("checkAfterSeconds")) or not _positive(peer.get("offlineGraceSeconds"))):
            raise SignInError("unavailable", "identity_malformed")
        email, name = identity.get("email"), identity.get("name")
        person = Person(person_id.lower(), self._issuer, identity["sub"], email if isinstance(email, str) else None, identity.get("email_verified") is True, name if isinstance(name, str) else None)
        organization = None if self._website is None else self._shared_organization(bearer, person_id)
        at = identity.get("auth_time")
        held = {"person": asdict(person), "organization": organization, "signed_in_at": at if type(at) is int and at > 0 else None, "receipt": receipt, "checked_at": asked_at,
                "check": min(peer["checkAfterSeconds"], LONGEST_CHECK), "grace": min(peer["offlineGraceSeconds"], LONGEST_GRACE)}
        if "account" in flow:
            # Two accounts are to be connected. Nothing is saved, and nobody is signed in, until the person has seen both and said yes.
            sealed = self._sealed("connect", {**held, "account": flow["account"], "session_until": expires}, min(expires, self._now() + CONNECT_SECONDS))
            return self._redirect(self._origin + local_path(flow["return_to"]), [self._cookie(self._connect_cookie, sealed, CONNECT_SECONDS), self._cookie(self._flow_cookie, "", 0)])
        data = self._on_sign_in(person, organization) if self._on_sign_in else None
        return self._start({**held, "data": data}, expires, flow["return_to"], self._flow_cookie)

    def _exchange(self, code: str, flow: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any], str]:
        endpoints = self._discover()
        body = urlencode({"grant_type": "authorization_code", "client_id": self._client_id, "code": code, "redirect_uri": self._redirect_uri,
                          "code_verifier": flow["verifier"], **self._client_proof()})
        status, tokens = self._fetch("POST", endpoints["token_endpoint"], {"Content-Type": "application/x-www-form-urlencoded"}, body.encode(), 8, "token_unavailable")
        if status != 200:
            refused = tokens.get("error") in ("invalid_client", "unauthorized_client")
            raise SignInError("unavailable" if status >= 500 else "setup" if refused else "expired", "client_refused" if refused else "code_refused")
        identity = self._claims(tokens.get("id_token"), endpoints["jwks_uri"], self._client_id)
        access = self._claims(tokens.get("access_token"), endpoints["jwks_uri"], "accesslobby-api")
        azp, audience = identity.get("azp"), identity["aud"]
        if (identity.get("nonce") != flow["nonce"] or azp not in (None, self._client_id) or (isinstance(audience, list) and len(audience) > 1 and azp != self._client_id)
                or access.get("azp") != self._client_id or access["sub"] != identity["sub"] or access.get("sid") != identity.get("sid")):
            raise SignInError("expired", "token_mismatch")
        # The person can take the request for a fresh sign-in out of the address. The signed time tells. Clocks may differ by a few seconds.
        if "fresh_from" in flow and (type(identity.get("auth_time")) is not int or identity["auth_time"] < flow["fresh_from"] - 5):
            raise SignInError("not_fresh", "sign_in_not_fresh")
        return identity, access, tokens["access_token"]

    def _claims(self, token: object, jwks_uri: str, audience: str) -> dict[str, Any]:
        try:
            if not isinstance(token, str):
                raise jwt.InvalidTokenError
            key_id = jwt.get_unverified_header(token).get("kid")
            key = next((item for item in self._signing_keys(jwks_uri) if item.key_id == key_id), None) or next(
                (item for item in self._signing_keys(jwks_uri, renew=True) if item.key_id == key_id), None)
            if key is None:
                raise jwt.InvalidTokenError
            # The times are checked below, against the same clock as everything else here.
            claims: dict[str, Any] = jwt.decode(token, key, algorithms=["RS256"], audience=audience, issuer=self._issuer,
                                                options={"require": ["sub", "exp", "iat", "aud", "iss"], "verify_exp": False, "verify_iat": False, "verify_nbf": False})
        except jwt.InvalidAudienceError:
            # The app is registered or configured wrongly; trying again cannot help.
            raise SignInError("setup", "token_aud_invalid") from None
        except jwt.InvalidIssuerError:
            raise SignInError("expired", "token_iss_invalid") from None
        except jwt.PyJWTError:
            raise SignInError("expired", "token_invalid") from None
        now = self._now()
        if not claims["sub"] or not all(_positive(claims[name]) for name in ("exp", "iat")) or not isinstance(claims.get("nbf", 0), (int, float)):
            raise SignInError("expired", "token_invalid")
        if claims["exp"] <= now - 5:
            raise SignInError("expired", "token_exp_invalid")
        if max(claims["iat"], claims.get("nbf", 0)) > now + 5:
            raise SignInError("expired", "token_nbf_invalid")
        return claims

    def _signing_keys(self, jwks_uri: str, renew: bool = False) -> list[jwt.PyJWK]:
        held, now = self._keys, self._now()
        # An unknown key asks again, but only once in RETRY_SECONDS: anyone can send a made-up key ID.
        if held and 0 <= now - held[0] < (RETRY_SECONDS if renew else KEYS_SECONDS):
            return held[1]
        status, found = self._fetch("GET", jwks_uri, {}, None, 5, "keys_unavailable")
        keys = []
        for item in found["keys"] if status == 200 and isinstance(found.get("keys"), list) else []:
            # The issuer also lists keys for other uses. Only its RS256 signing keys count here.
            if isinstance(item, dict) and item.get("kty") == "RSA" and item.get("use", "sig") == "sig" and item.get("alg", "RS256") == "RS256":
                try:
                    keys.append(jwt.PyJWK(item, "RS256"))
                except jwt.PyJWTError:
                    continue
        if not keys:
            raise SignInError("unavailable", "keys_unavailable")
        self._keys = (now, keys)
        return keys

    def _client_proof(self) -> dict[str, str]:
        """Proves this is the app (private_key_jwt). The key ID is the one developer tools shows."""
        if self._private_key is None:
            return {}
        try:
            key = load_pem_private_key(self._private_key.encode(), None)
        except (ValueError, TypeError):
            raise SignInError("setup", "private_key_unusable") from None

        def member(value: int, length: int = 0) -> str:
            return _base64url(value.to_bytes(length or (value.bit_length() + 7) // 8, "big"))

        if isinstance(key, ec.EllipticCurvePrivateKey) and key.curve.name == "secp256r1":
            point = key.public_key().public_numbers()
            algorithm, members = "ES256", {"crv": "P-256", "kty": "EC", "x": member(point.x, 32), "y": member(point.y, 32)}
        elif isinstance(key, rsa.RSAPrivateKey) and key.key_size >= 2048:
            numbers = key.public_key().public_numbers()
            algorithm, members = "RS256", {"e": member(numbers.e), "kty": "RSA", "n": member(numbers.n)}
        else:
            raise SignInError("setup", "private_key_unusable")
        # The key ID is the RFC 7638 thumbprint: the members in alphabetical order, with no spaces.
        thumbprint = _base64url(hashlib.sha256(json.dumps(members, separators=(",", ":")).encode()).digest())
        at = int(self._now())
        claims = {"iss": self._client_id, "sub": self._client_id, "aud": self._issuer, "jti": secrets.token_urlsafe(32), "iat": at, "exp": at + 60}
        return {"client_assertion_type": "urn:ietf:params:oauth:client-assertion-type:jwt-bearer", "client_assertion": jwt.encode(claims, key, algorithm, headers={"kid": thumbprint})}

    def _shared_organization(self, bearer: dict[str, str], person_id: str) -> dict[str, Any]:
        """The one organization the person chose for this app (ORG-001). It never decides entry, so an outage here does not stop sign-in."""
        try:
            reply = self._ask("GET", "/v1/my-organizations", {**bearer, "X-AccessLobby-Memberships-Contract": "accesslobby.memberships.v0.3"})
        except SignInError as error:
            if error.kind in ("unavailable", "busy"):
                return {"state": "unavailable"}
            raise
        choice, found, path = _record(reply.get("choice")), reply.get("organizations"), f"/apps/connected/{self._client_id}/organization"
        state = choice.get("state")
        malformed = SignInError("unavailable", "organization_malformed")
        if (reply.get("contract") != "accesslobby.memberships.v0.3" or _record(reply.get("person")).get("id") != person_id or state not in ("not_chosen", "chosen", "none", "ended")
                or choice.get("path") != path or not isinstance(found, list) or len(found) != (state == "chosen")):
            raise malformed
        shared = {"state": state, "choose_url": f"{self._website}{path}"}
        if not found:
            return shared
        row = _record(found[0])
        row_id, name, kind = row.get("id"), row.get("name"), row.get("organizationType")
        if (not isinstance(row_id, str) or not UUID.fullmatch(row_id) or not isinstance(name, str) or not 2 <= len(name) <= 120 or row.get("role") not in ("owner", "administrator", "member")
                or row.get("organizationStatus") not in ("active", "suspended") or not (kind is None or (isinstance(kind, str) and re.fullmatch(r"[a-z_]{1,40}", kind)))
                or row.get("typeStatus") not in ("self_described", "pending", "verified", "rejected")):
            raise malformed
        return {**shared, "id": row_id.lower(), "name": name, "role": row["role"], "status": row["organizationStatus"], "type": kind, "type_status": row["typeStatus"]}

    def _discover(self) -> dict[str, str]:
        held, now = self._discovered, self._now()
        if held and 0 <= now - held[0] < KEYS_SECONDS:
            return held[1]
        status, document = self._fetch("GET", f"{self._issuer}/.well-known/openid-configuration", {}, None, 5, "issuer_unavailable")
        if status != 200:
            raise SignInError("unavailable", "issuer_unavailable")
        found = {name: document.get(name) for name in ("authorization_endpoint", "token_endpoint", "jwks_uri", "end_session_endpoint")}
        if document.get("issuer") != self._issuer or not all(isinstance(url, str) and url.startswith(f"{_origin_of(self._issuer)}/") for url in found.values()):
            raise SignInError("setup", "issuer_mismatch")
        endpoints = {name: str(url) for name, url in found.items()}
        self._discovered = (now, endpoints)
        return endpoints

    def _ask(self, method: str, path: str, headers: Mapping[str, str]) -> dict[str, Any]:
        status, body = self._fetch(method, self._api + path, headers, b"" if method == "POST" else None, 5, "api_unavailable")
        if status != 200:
            raise SignInError.from_api(status, body)
        return body

    def _fetch(self, method: str, url: str, headers: Mapping[str, str], body: bytes | None, seconds: int, reason: str) -> tuple[int, dict[str, Any]]:
        try:
            status, content = self._http(method, url, {"Accept": "application/json", "User-Agent": "accesslobby-python-kit", **headers}, body, seconds)
            value = json.loads(content) if len(content) <= LARGEST_REPLY else None
        except Exception:
            raise SignInError("unavailable", reason) from None
        if not isinstance(value, dict):
            raise SignInError("unavailable", reason)
        return status, value

    def _receipt_headers(self, claims: dict[str, Any]) -> dict[str, str]:
        return {"Authorization": f"PeerSession {claims['receipt']}", "X-AccessLobby-Client-Id": self._client_id}

    # Encrypted cookies. Each is bound to its kind and to this app, so one can never stand in for another.
    def _seal(self, kind: str, claims: dict[str, Any], expires: float) -> str:
        nonce = os.urandom(12)
        return _base64url(nonce + self._cipher.encrypt(nonce, json.dumps({**claims, "exp": expires}, separators=(",", ":")).encode(), f"{self._client_id}:{kind}".encode()))

    def _open(self, kind: str, value: str | None) -> dict[str, Any] | None:
        if not value or len(value) > COOKIE_LIMIT or not re.fullmatch(r"[A-Za-z0-9_-]+", value):
            return None
        try:
            content = base64.urlsafe_b64decode(value + "=" * (-len(value) % 4))
            claims: dict[str, Any] = json.loads(self._cipher.decrypt(content[:12], content[12:], f"{self._client_id}:{kind}".encode()))
        except (InvalidTag, ValueError):
            return None
        return claims if self._now() < claims["exp"] else None

    def _cookie(self, name: str, value: str, seconds: int) -> str:
        return f"{name}={value}; Path={self._cookie_path}; HttpOnly; SameSite=Lax; Max-Age={seconds}{'; Secure' if self._secure else ''}"

    @staticmethod
    def _with_query(url: str, values: Mapping[str, str]) -> str:
        return f"{url}{'&' if '?' in url else '?'}{urlencode(values)}"

    @staticmethod
    def _redirect(location: str, cookies: list[str]) -> Reply:
        return Reply(303, [("Location", location), ("Cache-Control", "no-store"), ("Referrer-Policy", "no-referrer"), *(("Set-Cookie", item) for item in cookies)])

    def _failed(self, error: Exception, cookies: list[str] | None = None) -> Reply:
        # Never the error text itself: it could hold an address with a one-time code.
        if isinstance(error, SignInError):
            known = error
        else:
            known = SignInError("setup", "app_error")
            known.__cause__ = error
        if self._on_error:
            self._on_error(known)
        return Reply(known.status, [("Content-Type", "text/html; charset=utf-8"), ("Cache-Control", "no-store"), ("Referrer-Policy", "no-referrer"),
                                    *(("Set-Cookie", item) for item in cookies or [])], (self._error_page or SignInError.page)(known))

import base64
import json
import threading
import time
import unittest
import uuid
from datetime import datetime, timezone
from urllib.parse import parse_qs, urlsplit

import jwt
from accesslobby_kit import AccessLobby, SignInError, local_path
from cryptography.hazmat.primitives.asymmetric import ec, rsa
from cryptography.hazmat.primitives.serialization import Encoding, NoEncryption, PrivateFormat

ISSUER, API, ORIGIN, CLIENT = "https://id.test/realms/one", "https://api.test", "https://app.test", "example"
SIGNING, PERSON, SECRET = rsa.generate_private_key(65537, 2048), str(uuid.uuid4()), "s" * 32
STATUS = "/v1/peer-sessions/status"


def public(key, **more):
    return {**json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(key.public_key())), **more}


class World:
    """A small issuer and API. Its settings change what they answer."""

    def __init__(self):
        self.clock, self.calls, self.errors, self.settings, self.nonce, self.sent = float(int(time.time())), [], [], {}, "", {}
        self.signing, self.key_id, self.published = SIGNING, "k", [public(SIGNING, kid="e", use="enc", alg="RSA-OAEP"), public(SIGNING, kid="k", use="sig", alg="RS256")]

    def http(self, method, url, headers, body, seconds):
        path, settings = urlsplit(url).path, self.settings
        self.calls.append(path)
        if path in settings.get("down", []):
            raise OSError("connection refused")
        if "wait" in settings:
            settings["wait"].wait(5)

        def reply(value, *refusal):
            return (refusal[0], json.dumps({"error": refusal[1], "requestId": "req-1"}).encode()) if refusal else (200, json.dumps(value).encode())

        def sign(claims):
            whole = {"sub": "subject", "sid": "sid-1", "azp": CLIENT, "iss": ISSUER, "iat": int(self.clock), "exp": int(self.clock) + 900, **claims}
            return jwt.encode(whole, self.signing, "RS256", headers={"kid": self.key_id})

        if path.endswith("openid-configuration"):
            return reply({"issuer": ISSUER, "authorization_endpoint": f"{ISSUER}/auth", "token_endpoint": f"{ISSUER}/token", "jwks_uri": f"{ISSUER}/certs", "end_session_endpoint": f"{ISSUER}/logout", **settings.get("discovery", {})})
        if path.endswith("/certs"):
            return reply({"keys": self.published})
        if path.endswith("/token"):
            self.sent = {name: values[0] for name, values in parse_qs(body.decode()).items()}
            return reply({"id_token": sign({"aud": CLIENT, "nonce": self.nonce, "email": "a@b.test", "email_verified": True, **settings.get("id", {})}),
                          "access_token": sign({"aud": ["accesslobby-api"], **settings.get("access", {})})})
        if path == "/v1/application-entry":
            return reply({"contract": "accesslobby.app-entry.v0.1", "clientId": CLIENT, "admitted": True}, *settings.get("entry", ()))
        if path == "/v1/me":
            assert headers["X-AccessLobby-Session-Receipt"] == "1"
            return reply({"contract": "accesslobby.identity.v0.1", "person": {"id": PERSON, "status": "active"},
                          "peerSession": {"contract": "accesslobby.peer-session.v0.1", "receipt": "r" * 43, "expiresAt": int(self.clock) + 900, "checkAfterSeconds": 30, "offlineGraceSeconds": 90}})
        if path == "/v1/my-organizations":
            assert headers["X-AccessLobby-Memberships-Contract"] == "accesslobby.memberships.v0.3"
            rows = settings.get("organizations", [])
            return reply({"contract": "accesslobby.memberships.v0.3", "person": {"id": PERSON}, "choice": {"state": "chosen" if rows else "not_chosen", "path": f"/apps/connected/{CLIENT}/organization"},
                          "organizations": rows, **settings.get("sharing", {})}, *settings.get("organization_refusal", ()))
        if path == STATUS:
            assert (headers["Authorization"], headers["X-AccessLobby-Client-Id"]) == ("PeerSession " + "r" * 43, CLIENT)
            return reply({"contract": "accesslobby.peer-session.v0.1", "active": settings.get("active", True)}, *settings.get("status", ()))
        assert path == "/v1/peer-sessions/end", url
        return reply({"ended": True})


def cookies_of(reply):
    return dict(value.split(";")[0].split("=", 1) for name, value in reply.headers if name == "Set-Cookie")


def location(reply):
    return dict(reply.headers)["Location"]


class WithWorld(unittest.TestCase):
    def setUp(self):
        self.world = World()

    def kit(self, **options):
        return AccessLobby(**{"issuer": ISSUER, "api": API, "origin": ORIGIN, "client_id": CLIENT, "cookie_secret": SECRET, "http": self.world.http, "now": lambda: self.world.clock,
                              "on_error": lambda error: self.world.errors.append(error.code), **options})


class KitTest(WithWorld):
    def start(self, kit, query="returnTo=/reports?x=1"):
        reply = kit.sign_in(query)
        sent = {name: values[0] for name, values in parse_qs(urlsplit(location(reply)).query).items()}
        self.world.nonce = sent["nonce"]
        return sent, cookies_of(reply), reply

    def enter(self, kit):
        sent, cookies, _ = self.start(kit)
        return kit.callback(f"code=c&state={sent['state']}", cookies)

    def signed_in(self, kit):
        reply = self.enter(kit)
        self.assertEqual(reply.status, 303, self.world.errors)
        return cookies_of(reply)

    def test_sign_in_uses_pkce_state_and_nonce_and_comes_back_to_the_page_the_person_wanted(self):
        kit = self.kit(on_sign_in=lambda person, organization: {"user": f"local-{person.subject}"})
        sent, _, reply = self.start(kit, "create=1")
        self.assertEqual((sent["code_challenge_method"], sent["redirect_uri"], sent["scope"], sent["prompt"]), ("S256", f"{ORIGIN}/auth/callback", "openid profile email", "create"))
        self.assertRegex(dict(reply.headers)["Set-Cookie"], r"^__Host-al-flow=[A-Za-z0-9_-]+; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800; Secure$")
        reply = self.enter(kit)
        self.assertEqual(location(reply), f"{ORIGIN}/reports?x=1")
        self.assertNotIn("client_assertion", self.world.sent)
        cookies = cookies_of(reply)
        session = kit.session(cookies)
        self.assertEqual((session.state, session.person.id, session.person.email_verified, session.data, session.organization), ("active", PERSON, True, {"user": "local-subject"}, None))
        self.assertEqual(session.expires_at, datetime.fromtimestamp(self.world.clock + 900, timezone.utc))
        self.assertLess(self.world.calls.index("/v1/application-entry"), self.world.calls.index("/v1/me"), "entry is asked first")

    def test_a_person_who_may_not_enter_gets_no_session_and_no_local_account(self):
        created = []
        kit = self.kit(on_sign_in=lambda person, organization: created.append(person))
        for refusal, words, status in [((403, "application_entry_denied"), "do not have access", 403), ((403, "application_signup_closed"), "not taking new members", 403), ((403, "identity_suspended"), "suspended", 403),
                                       ((401, "session_ended"), "sign-in ended", 401), ((503, "identity_unavailable"), "not available", 503), ((429, "request_budget_exceeded"), "Too many", 429)]:
            self.world.settings = {"entry": refusal}
            reply = self.enter(kit)
            self.assertEqual(reply.status, status)
            self.assertIn(words, reply.body)
            self.assertNotIn(kit.session_cookie, cookies_of(reply))
        self.assertEqual(created, [])

    def test_a_changed_state_nonce_audience_client_subject_or_issuer_is_refused(self):
        kit = self.kit()
        sent, cookies, _ = self.start(kit)
        for query in ("code=c&state=other", "code=c", f"code=c&state={sent['state']}&state={sent['state']}", f"code=c&state={sent['state']}&iss=https://other.test", "code=c&state=%C3%A9"):
            self.assertEqual(kit.callback(query, cookies).status, 400, query)
        self.assertEqual(kit.callback(f"code=c&state={sent['state']}", {}).status, 400)
        self.world.clock += 1801
        self.assertEqual(kit.callback(f"code=c&state={sent['state']}", cookies).status, 400, "open too long")
        for change in ({"id": {"nonce": "other"}}, {"id": {"azp": "other"}}, {"access": {"azp": "other"}}, {"access": {"sub": "other"}}, {"access": {"sid": "other"}}, {"id": {"exp": 1}},
                       {"id": {"iss": "https://other.test"}}, {"id": {"iat": int(self.world.clock) + 9000}}, {"id": {"aud": [CLIENT, "x"], "azp": None}}):
            self.world.settings, self.world.calls = change, []
            self.assertEqual(self.enter(kit).status, 400, change)
            self.assertNotIn("/v1/me", self.world.calls)
        for change in ({"id": {"aud": "other"}}, {"access": {"aud": "other"}}):
            self.world.settings, self.world.errors = change, []
            self.assertEqual((self.enter(kit).status, self.world.errors), (500, ["token_aud_invalid"]), "a setup mistake is not called a slow sign-in")
        for discovery in ({"issuer": "https://other.test"}, {"token_endpoint": "https://id.test.evil.test/token"}):
            self.world.settings = {"discovery": discovery}
            self.assertEqual(self.kit().sign_in().status, 500)

    def test_a_new_signing_key_is_found_and_a_foreign_one_is_refused(self):
        kit = self.kit()
        self.signed_in(kit)
        self.world.signing, self.world.key_id = rsa.generate_private_key(65537, 2048), "new"
        self.assertEqual(self.enter(kit).status, 400)
        self.world.published.append(public(self.world.signing, kid="new", use="sig", alg="RS256"))
        self.world.clock += 16
        self.signed_in(kit)
        self.world.signing = rsa.generate_private_key(65537, 2048)
        self.assertEqual((self.enter(kit).status, self.world.errors[-1]), (400, "token_invalid"))

    def test_a_cookie_from_another_app_another_secret_or_the_sign_in_step_is_not_a_session(self):
        kit = self.kit()
        cookies = self.signed_in(kit)
        value = cookies[kit.session_cookie]
        self.assertNotIn(b"r" * 43, base64.urlsafe_b64decode(value + "=="), "the receipt is encrypted")
        for other in (self.kit(cookie_secret="z" * 32), self.kit(client_id="other")):
            self.assertEqual(other.session(cookies).state, "signed-out")
        _, flow, _ = self.start(kit)
        for bad in (flow["__Host-al-flow"], value[:-2] + ("AA" if not value.endswith("AA") else "BB"), "", "é", "a"):
            self.assertEqual(kit.session({kit.session_cookie: bad}).state, "signed-out")

    def test_the_session_is_checked_every_30_seconds_once_and_ends_when_accesslobby_says_so(self):
        kit = self.kit()
        cookies = self.signed_in(kit)
        self.world.clock += 29
        kit.session(cookies)
        self.assertEqual(self.world.calls.count(STATUS), 0)
        self.world.clock += 100
        self.world.settings = {"wait": threading.Event()}
        states = []
        threads = [threading.Thread(target=lambda: states.append(kit.session(cookies).state)) for _ in range(5)]
        for thread in threads:
            thread.start()
        time.sleep(0.2)
        self.world.settings["wait"].set()
        for thread in threads:
            thread.join()
        self.assertEqual((states, self.world.calls.count(STATUS)), (["active"] * 5, 1))
        self.world.clock += 31
        self.world.settings = {"active": False}
        self.assertEqual(kit.session(cookies).state, "signed-out")
        self.world.settings = {}
        self.world.clock += 31
        self.assertEqual(kit.session(cookies).state, "signed-out", "an ended session does not return")
        other = self.kit()
        cookies = self.signed_in(other)
        self.world.clock += 901
        self.assertEqual(self.kit().session(cookies).state, "signed-out", "and never outlives the receipt")

    def test_an_outage_keeps_a_checked_session_for_under_90_seconds_then_says_unavailable_then_recovers(self):
        kit = self.kit()
        cookies = self.signed_in(kit)
        self.world.settings = {"down": [STATUS]}
        self.world.clock += 40
        self.assertEqual([kit.session(cookies).state for _ in range(2)] + [self.world.calls.count(STATUS)], ["active", "active", 1])
        self.world.clock += 50
        self.assertEqual(kit.session(cookies).state, "unavailable")
        self.assertEqual(self.kit().session(cookies).state, "unavailable", "a new process has the same limit")
        self.world.settings = {}
        self.world.clock += 16
        self.assertEqual(kit.session(cookies).state, "active")
        self.world.settings = {"status": (401, "invalid_peer_session")}
        self.world.clock += 31
        self.assertEqual(kit.session(cookies).state, "signed-out")

    def test_signing_out_needs_a_form_on_this_app_and_ends_this_app_or_the_shared_sign_in(self):
        kit = self.kit()
        cookies = self.signed_in(kit)
        self.assertEqual([kit.sign_out("GET", cookies, ORIGIN, {}).status, kit.sign_out("POST", cookies, "https://evil.test", {}).status, kit.sign_out("POST", cookies, None, {}).status], [405, 403, 403])
        self.assertEqual(kit.session(cookies).state, "active")
        everywhere = kit.sign_out("POST", cookies, ORIGIN, {"everywhere": "1"})
        self.assertEqual(location(everywhere), f"{ISSUER}/logout?client_id={CLIENT}&post_logout_redirect_uri=https%3A%2F%2Fapp.test%2F")
        self.assertEqual((self.world.calls.count("/v1/peer-sessions/end"), cookies_of(everywhere)), (1, {kit.session_cookie: ""}))
        self.world.settings = {"down": ["/v1/peer-sessions/end"]}
        partial = kit.sign_out("POST", cookies, ORIGIN, {"everywhere": "1"})
        self.assertEqual((partial.status, cookies_of(partial)), (503, {kit.session_cookie: ""}))
        self.assertIn("signed out of this app only", partial.body)
        kit = self.kit()
        self.assertEqual(location(kit.sign_out("POST", cookies, ORIGIN, {})), f"{ORIGIN}/")
        self.assertEqual(kit.session(cookies).state, "signed-out", "a copied cookie no longer works here")

    def test_with_the_website_the_app_sees_only_the_organization_the_person_chose(self):
        given, website, path = [], "https://accesslobby.test", f"/apps/connected/{CLIENT}/organization"
        kit = self.kit(website=website, on_sign_in=lambda person, organization: given.append(organization["state"]))
        row = {"id": str(uuid.uuid4()), "name": "Ama’s Shop", "role": "owner", "organizationStatus": "active", "organizationType": "business", "typeStatus": "self_described"}
        shared = lambda: kit.session(self.signed_in(kit)).organization  # noqa: E731
        self.assertEqual(shared(), {"state": "not_chosen", "choose_url": website + path})
        self.world.settings = {"organizations": [row]}
        self.assertEqual(shared(), {"state": "chosen", "choose_url": website + path, "id": row["id"], "name": "Ama’s Shop", "role": "owner", "status": "active", "type": "business", "type_status": "self_described"})
        for refusal in ((503, "identity_unavailable"), (429, "request_budget_exceeded")):
            self.world.settings = {"organization_refusal": refusal}
            self.assertEqual(shared(), {"state": "unavailable"})
        self.assertEqual(given, ["not_chosen", "chosen", "unavailable", "unavailable"])
        self.world.settings = {"organization_refusal": (403, "identity_suspended")}
        self.assertEqual(self.enter(kit).status, 403)
        for rows, sharing in (([row, {**row, "id": PERSON}], {}), ([row], {"choice": {"state": "none", "path": path}}), ([row], {"person": {"id": str(uuid.uuid4())}}),
                              ([row], {"contract": "accesslobby.memberships.v0.1"}), ([{**row, "role": "god"}], {}), ([], {"choice": {"state": "not_chosen", "path": "//evil.test"}})):
            self.world.settings, self.world.errors = {"organizations": rows, "sharing": sharing}, []
            self.assertEqual((self.enter(kit).status, self.world.errors), (503, ["organization_malformed"]))

    def test_with_a_private_key_every_token_request_proves_the_app(self):
        for algorithm, key in (("ES256", ec.generate_private_key(ec.SECP256R1())), ("RS256", rsa.generate_private_key(65537, 2048))):
            self.enter(self.kit(private_key=key.private_bytes(Encoding.PEM, PrivateFormat.PKCS8, NoEncryption()).decode()))
            proof = jwt.decode(self.world.sent["client_assertion"], key.public_key(), [algorithm], audience=ISSUER, issuer=CLIENT)
            self.assertEqual((proof["sub"], proof["exp"] - proof["iat"]), (CLIENT, 60))
            self.assertRegex(jwt.get_unverified_header(self.world.sent["client_assertion"])["kid"], r"^[A-Za-z0-9_-]{43}$")
        self.assertEqual((self.enter(self.kit(private_key="not a key")).status, self.world.errors), (500, ["private_key_unusable"]))

    def test_a_failure_in_the_app_is_reported_without_its_text(self):
        seen = []

        def broken(person, organization):
            raise RuntimeError("database password")

        reply = self.enter(self.kit(on_sign_in=broken, on_error=seen.append))
        self.assertEqual((reply.status, seen[0].code, str(seen[0].__cause__)), (500, "app_error", "database password"))
        self.assertNotIn("database", reply.body)
        self.assertEqual(self.kit(error_page=lambda error: f"Mine: {error.title}").callback("", {}).body, "Mine: This sign-in took too long")
        self.assertEqual((self.enter(self.kit(on_sign_in=lambda *_: "x" * 4000)).status, self.world.errors[-1]), (500, "session_data_too_large"))
        self.assertEqual(SignInError.from_api(418, {"error": ["odd"]}).kind, "setup")

    def test_unsafe_settings_are_refused_at_the_start(self):
        for bad in ({"cookie_secret": "short"}, {"issuer": "http://id.test/realms/one"}, {"origin": "https://app.test/path"}, {"origin": "https://a@app.test"}, {"client_id": "A B"}, {"callback_path": "//evil.test"}, {"website": "ftp://x.test"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.kit(**bad)
        for path in ("//evil.test", "/\\evil.test", "https://evil.test", "/a\nb", None, "/..//evil.test", "/a/../..//evil.test", "/.%2e//evil.test", "/x\n"):
            self.assertEqual(local_path(path), "/")
        self.assertEqual(local_path("/a.b/c?b=//1#c"), "/a.b/c?b=//1#c")


    def test_a_fresh_sign_in_is_asked_for_and_proved_by_the_signed_time(self):
        kit, at = self.kit(), int(self.world.clock)
        self.assertEqual([self.start(kit, "fresh=1")[0].get(name) for name in ("prompt", "max_age")], ["login", "0"])
        self.assertEqual([self.start(kit, "fresh=1&create=1")[0].get(name) for name in ("prompt", "max_age")], ["create", "0"])
        self.assertNotIn("max_age", self.start(kit)[0])
        for time_, status in ((at, 303), (at - 5, 303), (at - 6, 400), (None, 400), (str(at), 400), (True, 400)):
            self.world.settings = {"id": {"auth_time": time_}}
            sent, cookies, _ = self.start(kit, "fresh=1")
            self.assertEqual(kit.callback(f"code=c&state={sent['state']}", cookies).status, status, time_)
        self.assertEqual(self.world.errors, ["sign_in_not_fresh"] * 4)
        self.world.settings = {"id": {"auth_time": at - 6000}}
        self.assertEqual(kit.session(self.signed_in(kit)).signed_in_at, datetime.fromtimestamp(at - 6000, timezone.utc))

    def test_an_email_is_only_filled_in(self):
        hint = lambda *given: parse_qs(urlsplit(location(self.kit().sign_in(*given))).query).get("login_hint")  # noqa: E731
        self.assertEqual(hint("create=1", "ama+1@shop.test"), ["ama+1@shop.test"])
        for bad in ("no address", "a@b.test\n", "a" * 250 + "@b.test", None):
            self.assertIsNone(hint("login_hint=x@y.test&email=x@y.test", bad))

    def test_apps_on_one_host_name_keep_their_cookies_apart(self):
        kit = self.kit(cookie_name="shop", cookie_path="/shop", callback_path="/shop/auth/callback")
        sent, cookies, reply = self.start(kit)
        self.assertRegex(dict(reply.headers)["Set-Cookie"], r"^__Secure-shop-flow=[^;]+; Path=/shop; HttpOnly; SameSite=Lax; Max-Age=1800; Secure$")
        self.assertEqual(kit.session(cookies_of(kit.callback(f"code=c&state={sent['state']}", cookies))).state, "active")
        with self.assertRaises(ValueError):
            kit.connect("a", "/account/connect")
        for bad in ({"cookie_name": "A b"}, {"cookie_path": "/shop"}, {"cookie_path": "/a/", "callback_path": "/a/auth"}, {"cookie_path": "/a;b", "callback_path": "/a;b/auth"}):
            with self.assertRaises(ValueError, msg=str(bad)):
                self.kit(**bad)

    ACCOUNT = "session-1:user-1"

    def come_back(self, kit, signed_in_at=None):
        reply = kit.connect(self.ACCOUNT, "/account/connect")
        sent = {name: values[0] for name, values in parse_qs(urlsplit(location(reply)).query).items()}
        self.assertEqual((sent["prompt"], sent["max_age"]), ("login", "0"))
        self.world.nonce = sent["nonce"]
        self.world.settings["id"] = {"auth_time": signed_in_at or int(self.world.clock)}
        return kit.callback(f"code=c&state={sent['state']}", cookies_of(reply))

    def test_an_account_the_app_already_has_is_connected_only_after_a_fresh_sign_in_and_a_yes(self):
        signed_in, saved = [], []
        kit = self.kit(on_sign_in=lambda person, organization: signed_in.append(person))
        back = self.come_back(kit)
        self.assertEqual(location(back), f"{ORIGIN}/account/connect")
        cookies = cookies_of(back)
        self.assertEqual((signed_in, set(cookies)), ([], {"__Host-al-connect", "__Host-al-flow"}), "nobody is signed in yet")
        self.assertEqual(kit.session({kit.session_cookie: cookies["__Host-al-connect"]}).state, "signed-out")
        waiting = kit.pending_connection(cookies, self.ACCOUNT)
        self.assertEqual((waiting.person.id, waiting.person.email, waiting.expires_at), (PERSON, "a@b.test", datetime.fromtimestamp(self.world.clock + 600, timezone.utc)))

        def save(person):
            saved.append(person.id)
            return {"user": "user-1"}

        done = kit.finish_connection("POST", cookies, ORIGIN, self.ACCOUNT, save, "/account")
        self.assertEqual((done.status, location(done), saved, cookies_of(done)["__Host-al-connect"]), (303, f"{ORIGIN}/account", [PERSON], ""))
        session = kit.session(cookies_of(done))
        self.assertEqual((session.state, session.data, session.expires_at), ("active", {"user": "user-1"}, datetime.fromtimestamp(self.world.clock + 900, timezone.utc)))

    def test_another_user_another_sign_in_another_site_or_a_late_answer_connects_nothing(self):
        kit, save = self.kit(), lambda person: self.fail("nothing may be saved")
        cookies = cookies_of(self.come_back(kit))
        for account in ("session-1:user-2", "session-2:user-1"):
            self.assertIsNone(kit.pending_connection(cookies, account))
            self.assertEqual(kit.finish_connection("POST", cookies, ORIGIN, account, save).status, 400)
        self.assertEqual([kit.finish_connection(method, cookies, origin, self.ACCOUNT, save).status for method, origin in (("POST", "https://evil.test"), ("POST", None), ("GET", ORIGIN))], [403, 403, 405])
        self.assertEqual(kit.finish_connection("POST", {}, ORIGIN, self.ACCOUNT, save).status, 400)
        self.world.clock += 31
        self.world.settings["active"] = False
        self.assertEqual(kit.finish_connection("POST", cookies, ORIGIN, self.ACCOUNT, save).status, 401, "the AccessLobby session ended while the page was open")
        self.world.settings, self.world.clock = {}, self.world.clock + 569
        self.assertEqual(self.kit().finish_connection("POST", cookies, ORIGIN, self.ACCOUNT, save).status, 400, "after ten minutes the person starts again")
        for bad in (("", "/x"), ("a", "https://evil.test")):
            with self.assertRaises(ValueError):
                kit.connect(*bad)

    def test_an_old_sign_in_a_refused_entry_or_another_link_connects_nothing(self):
        kit = self.kit()
        back = self.come_back(kit, int(self.world.clock) - 60)
        self.assertEqual((back.status, self.world.errors, cookies_of(back)), (400, ["sign_in_not_fresh"], {}))
        self.world.settings = {"entry": (403, "application_entry_denied")}
        back = self.come_back(kit)
        self.assertEqual((back.status, cookies_of(back)), (403, {}))
        self.world.settings = {}

        def taken(person):
            raise SignInError("already_connected", "link_exists")

        reply = kit.finish_connection("POST", cookies_of(self.come_back(kit)), ORIGIN, self.ACCOUNT, taken)
        self.assertEqual((reply.status, self.world.errors[-1], cookies_of(reply)), (409, "link_exists", {}))
        self.assertIn("already connected", reply.body)


class FrameworkTest(WithWorld):
    """The same sign-in through each framework's own test client."""

    def walk(self, get, post):
        """`get` and `post` take a path and give (status, headers by lower-case name)."""
        status, headers = get("/auth/sign-in?returnTo=/reports")
        self.assertEqual(status, 303)
        sent = {name: values[0] for name, values in parse_qs(urlsplit(headers["location"]).query).items()}
        self.world.nonce = sent["nonce"]
        self.assertIn("HttpOnly", headers["set-cookie"])
        self.assertIn("SameSite=Lax", headers["set-cookie"])
        status, headers = get(f"/auth/callback?code=c&state={sent['state']}")
        self.assertEqual((status, headers["location"], headers["cache-control"]), (303, f"{ORIGIN}/reports", "no-store"), self.world.errors)
        self.assertEqual(get("/")[1]["x-state"], "active")
        self.assertEqual((get("/auth/other")[0], get("/auth/sign-out")[0]), (404, 405))
        self.assertEqual(post("/auth/sign-out", {}, "https://evil.test")[0], 403)
        status, headers = post("/auth/sign-out", {"everywhere": "1"}, ORIGIN)
        self.assertEqual((status, headers["location"].split("?")[0]), (303, f"{ISSUER}/logout"))
        self.assertEqual(get("/")[1]["x-state"], "signed-out")
        status, headers = get("/auth/callback?code=c&state=x")
        self.assertEqual((status, headers["content-type"]), (400, "text/html; charset=utf-8"))

    def test_flask(self):
        from accesslobby_kit.flask import accesslobby_blueprint
        from flask import Flask, request

        kit, app = self.kit(), Flask(__name__)
        app.register_blueprint(accesslobby_blueprint(kit))
        app.get("/")(lambda: ("", {"X-State": kit.session(request.cookies).state}))
        client = app.test_client()
        plain = lambda reply: (reply.status_code, {name.lower(): value for name, value in reply.headers})  # noqa: E731
        self.walk(lambda path: plain(client.get(path, base_url=ORIGIN)), lambda path, form, origin: plain(client.post(path, data=form, headers={"Origin": origin}, base_url=ORIGIN)))

    def test_django(self):
        import django
        from accesslobby_kit.django import accesslobby_view
        from django.conf import settings
        from django.http import HttpResponse
        from django.test import Client
        from django.urls import path

        kit = self.kit()
        urls = type("Urls", (), {"urlpatterns": [path("auth/<str:step>", accesslobby_view(kit)), path("", lambda request: HttpResponse(headers={"X-State": kit.session(request.COOKIES).state}))]})
        settings.configure(ROOT_URLCONF=urls, ALLOWED_HOSTS=["app.test"], SECRET_KEY=SECRET, MIDDLEWARE=["django.middleware.csrf.CsrfViewMiddleware"])
        django.setup()
        client = Client()

        def plain(reply):
            headers = {name.lower(): value for name, value in reply.items()}
            return reply.status_code, {**headers, "set-cookie": reply.cookies.output(header="")}

        self.walk(lambda url: plain(client.get(url, secure=True, headers={"host": "app.test"})), lambda url, form, origin: plain(client.post(url, form, secure=True, headers={"host": "app.test", "origin": origin})))
        strict = Client(enforce_csrf_checks=True)
        self.assertEqual(strict.post("/auth/sign-out", {}, secure=True, headers={"host": "app.test", "origin": ORIGIN}).status_code, 403, "Django's own check stays on")

    def test_fastapi(self):
        from accesslobby_kit.fastapi import accesslobby_router
        from fastapi import FastAPI, Request, Response
        from fastapi.testclient import TestClient

        kit, app = self.kit(), FastAPI()
        app.include_router(accesslobby_router(kit))

        @app.get("/")
        def home(request: Request):
            return Response(headers={"X-State": kit.session(request.cookies).state})

        client = TestClient(app, base_url=ORIGIN, follow_redirects=False)
        plain = lambda reply: (reply.status_code, dict(reply.headers))  # noqa: E731
        self.walk(lambda path: plain(client.get(path)), lambda path, form, origin: plain(client.post(path, data=form, headers={"Origin": origin})))
        self.assertEqual(client.post("/auth/sign-out", content=b"x" * 70_000).status_code, 413)


if __name__ == "__main__":
    unittest.main()

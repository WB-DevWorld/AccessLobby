"""The scheduled sign-in journey and alarm-state reader against a local stand-in."""
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import io
import json
import threading
import unittest
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit

from infra.scripts import alert_status, sign_in_journey

REALM = "/realms/first-party"
FORM = f'<form id="kc-form-login" action="{REALM}/authenticate"><input name="username"><input name="password"></form>'
CONFIRM = f'<form action="{REALM}/confirm"><input name="session_code" value="s"></form>'


class Stand(BaseHTTPRequestHandler):
    broken = None

    def log_message(self, *args):
        pass

    def answer(self, status, body="", location=None, cookie=None):
        self.send_response(status)
        for name, value in (("Location", location), ("Set-Cookie", cookie)):
            if value:
                self.send_header(name, value)
        self.end_headers()
        self.wfile.write(body.encode())

    def has(self, cookie):
        return cookie in (self.headers.get("Cookie") or "")

    def do_GET(self):
        path = urlsplit(self.path).path
        if path == "/auth/login":
            if self.broken == "discovery":
                return self.answer(307, location="/?error=issuer_unavailable")
            if self.broken == "elsewhere":
                return self.answer(307, location="https://elsewhere.example/")
            return self.answer(307, location=REALM + "/auth")
        if path == REALM + "/auth":
            if self.has("sso=1"):
                return self.answer(302, location="/auth/callback?code=c")
            return self.answer(200, FORM)
        if path == "/auth/callback":
            return self.answer(307, location="/identity", cookie="session=1; Path=/; HttpOnly")
        if path == "/identity":
            return self.answer(200, '<a href="/sign-out">' if self.has("session=1") else "Sign in")
        if path == REALM + "/logout":
            return self.answer(200, CONFIRM)
        return self.answer(200, "home")

    def do_POST(self):
        path = urlsplit(self.path).path
        form = parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode())
        if path == REALM + "/authenticate":
            if form["password"] != ["right"]:
                return self.answer(200, FORM)
            return self.answer(302, location="/auth/callback?code=c", cookie="sso=1; Path=/; Secure; HttpOnly")
        if path == "/auth/logout" and self.headers.get("Origin"):
            return self.answer(303, location=REALM + "/logout", cookie="session=; Path=/; Max-Age=0")
        if path == REALM + "/confirm" and form["session_code"] == ["s"]:
            cookie = None if self.broken == "logout" else "sso=; Path=/; Max-Age=0"
            return self.answer(302, location="/", cookie=cookie)
        return self.answer(400)


class SignInJourneyTests(unittest.TestCase):
    def setUp(self):
        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Stand)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.addCleanup(setattr, Stand, "broken", None)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.origin = f"http://127.0.0.1:{self.server.server_port}"

    def journey(self, *account, broken=None):
        Stand.broken = broken
        report = sign_in_journey.journey(self.origin, self.origin + REALM, *account)
        return report["passed"], [(step["step"], step.get("reason")) for step in report["steps"]]

    def test_without_an_account_it_stops_at_the_form(self):
        self.assertEqual(self.journey(), (True, [("sign_in_page", None)]))

    def test_signs_in_and_out(self):
        self.assertEqual(self.journey("person", "right"), (True, [
            ("sign_in_page", None), ("sign_in", None), ("account_page", None), ("sign_out", None)]))

    def test_names_the_step_that_failed(self):
        self.assertEqual(self.journey(broken="discovery"), (False, [("sign_in_page", "sign_in_error")]))
        self.assertEqual(self.journey(broken="elsewhere"), (False, [("sign_in_page", "left_accesslobby")]))
        self.assertEqual(self.journey("person", "wrong"),
                         (False, [("sign_in_page", None), ("sign_in", "not_accepted")]))
        self.assertEqual(self.journey("person", "right", broken="logout")[1][-1], ("sign_out", "sign_in_form_missing"))


class AlertStatusTests(unittest.TestCase):
    def result(self, *replies):
        output = io.StringIO()
        argv = ["alert_status.py", "--target", "staging", "--web-origin", "https://web.example", "--api-origin", "https://api.example"]
        with patch.object(alert_status, "read_url", side_effect=replies), patch("sys.argv", argv), redirect_stdout(output):
            return alert_status.main(), output.getvalue()

    def reply(self, status, **checks):
        return 200, json.dumps({"status": status, "checks": checks}).encode(), "application/json"

    def test_healthy_and_older_releases_pass(self):
        code, output = self.result(self.reply("ok", serverErrors="ok"), (404, b"", "text/html"))
        self.assertEqual(code, 0)
        self.assertIn("::warning title=staging api", output)

    def test_attention_unknown_and_unreadable_fail_with_the_cause(self):
        code, output = self.result(self.reply("ok", serverErrors="ok"),
                                   self.reply("attention", serverErrors="ok", signInFailures="attention"))
        self.assertEqual(code, 1)
        self.assertIn("Too many in the last 30 minutes: failed sign-ins", output)
        self.assertIn("now over: server errors", self.result(self.reply("recent", serverErrors="recent"), self.reply("ok"))[1])
        self.assertEqual(self.result(self.reply("ok"), self.reply("unknown", signInFailures="unknown"))[0], 1)
        self.assertEqual(self.result(OSError(), self.reply("ok"))[0], 1)


if __name__ == "__main__":
    unittest.main()

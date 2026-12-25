"""The app a person came from leads sign-in pages and emails (ADR 029)."""
import hashlib
from pathlib import Path
import re
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
THEME = ROOT / "infra/keycloak/themes/accesslobby"


class AppNameReconciliationTests(unittest.TestCase):
    def names(self, clients, **changes):
        result, calls = run_reconciliation(self, clients=clients, **changes)
        self.assertEqual(result.returncode, 0, result.stderr)
        return result, [row["body"] for row in calls if row["command"] == "names-body"]

    def test_registered_names_are_stored_in_either_field_order_with_apostrophes_escaped(self):
        _, written = self.names([{"clientId": "matlao-staging", "name": "Matlao staging"},
                                 {"name": "Ama's Shop", "clientId": "ama-shop"}])
        self.assertEqual(written, [{"accesslobbyApp.matlao-staging": "Matlao staging",
                                    "accesslobbyApp.ama-shop": "Ama''s Shop"}])

    def test_internal_unnamed_and_unsafe_names_are_left_out(self):
        _, written = self.names([
            {"id": "id-account", "clientId": "account", "name": "${client_account}"},
            {"clientId": "accesslobby-web", "name": "AccessLobby web"},
            {"clientId": "reference-consumer", "name": "reference-consumer"},
            {"clientId": "nameless"},
            {"clientId": "quoted", "name": 'A "quoted" app'},
            {"clientId": "markup", "name": "<b>App</b>"},
            {"clientId": "accesslobby-partner", "name": "Partner app"},
            {"clientId": "good", "name": "Good app"}])
        self.assertEqual(written, [{"accesslobbyApp.accesslobby-partner": "Partner app",
                                    "accesslobbyApp.good": "Good app"}])

    def test_no_named_app_writes_nothing_and_a_refused_write_only_warns(self):
        _, written = self.names([])
        self.assertEqual(written, [])
        result, _ = self.names([{"clientId": "good", "name": "Good app"}], namesExit=1)
        self.assertIn("app names for emails were not updated", result.stderr)


class AppBrandingThemeTests(unittest.TestCase):
    def test_login_layout_is_the_upstream_layout_plus_only_the_app_name(self):
        notice, body = (THEME / "login/template.ftl").read_text(encoding="utf-8").split("-->\n", 1)
        self.assertIn("SPDX-License-Identifier: Apache-2.0", notice)
        self.assertIn("https://github.com/keycloak/keycloak/blob/26.8.4/", notice)
        start, end = "<#-- accesslobby-app:start -->\n", "<#-- accesslobby-app:end -->\n"
        self.assertEqual(body.count(start), 3)
        body = re.sub(re.escape(start) + ".*?" + re.escape(end), "", body, flags=re.S)
        # The username macro's body is AccessLobby's "Signing in as ... Not you?" line, not upstream's read-only box.
        body, replaced = re.subn(r"<#-- accesslobby-username:start.*?<#-- accesslobby-username:end -->\n", "", body, flags=re.S)
        self.assertEqual(replaced, 1)
        # ADR 033: the sign-up status script on the login page (tested in test_keycloak_theme.py).
        body = re.sub(r"<#-- accesslobby-signup:start \(ADR 033\) -->\n.*?<#-- accesslobby-signup:end -->\n", "", body, flags=re.S)
        # The note after a refused password (EA-015, tested in test_keycloak_theme.py).
        body, replaced = re.subn(r"<#-- accesslobby-try-note:start.*?<#-- accesslobby-try-note:end -->\n", "", body, flags=re.S)
        self.assertEqual(replaced, 1)
        body = body.replace('<#if alApp?has_content>${alApp} · </#if>', "")
        body = body.replace('<#if alApp?has_content> al-has-app</#if>', "")
        head, rest = body.split('<#if alApp?has_content>\n<#if properties.appLogoOrigin')
        body = head + rest.split('</p>\n</#if>\n', 1)[1]
        head, rest = body.split('<#if alApp?has_content && pageId == "login">')
        body = head + '<#nested "header">' + rest.split('<#else><#nested "header"></#if>', 1)[1]
        self.assertEqual(hashlib.sha256(body.encode()).hexdigest(),
                         "62200739ef3153430c614c27f6e3404ae2a697e271a70d552fa56f2e1b52503b")

    def test_email_templates_never_bypass_escaping(self):
        for path in (THEME / "email").rglob("*.ftl"):
            self.assertNotIn("no_esc", path.read_text(encoding="utf-8"), path.name)
        for name in ("email-verification.ftl", "password-reset.ftl", "accesslobby-app.ftl"):
            self.assertTrue((THEME / "email/html" / name).is_file())
            self.assertTrue((THEME / "email/text" / name).read_text(encoding="utf-8")
                            .startswith('<#ftl output_format="plainText">'))


if __name__ == "__main__":
    unittest.main()

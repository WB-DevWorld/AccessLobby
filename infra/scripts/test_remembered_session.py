"""Opt-in 30-day sign-in: a person ticks the box; everyone else keeps short limits."""
import json
from pathlib import Path
import re
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
DAYS = 30
SETTINGS = {"rememberMe": True, "ssoSessionIdleTimeoutRememberMe": DAYS * 86400,
            "ssoSessionMaxLifespanRememberMe": DAYS * 86400}


class RememberedSessionTests(unittest.TestCase):
    def test_new_realms_import_the_choice(self):
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertEqual({key: realm.get(key) for key in SETTINGS}, SETTINGS)

    def test_existing_realms_get_the_choice_and_keep_the_ordinary_limits(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        sets = [item for call in calls if call["command"] == "update" for item in call["sets"]]
        self.assertEqual([item for item in sets if item.startswith(("rememberMe", "ssoSession", "clientSession"))],
                         ["rememberMe=true", "ssoSessionIdleTimeoutRememberMe=2592000",
                          "ssoSessionMaxLifespanRememberMe=2592000"])
        self.assertIn("remembered_session=2592000", result.stdout)

    def test_a_different_readback_fails_reconciliation(self):
        for key, value in (("rememberMe", False), ("ssoSessionIdleTimeoutRememberMe", 0),
                           ("ssoSessionMaxLifespanRememberMe", 25920000), ("ssoSessionMaxLifespanRememberMe", None)):
            with self.subTest(key=key, value=value):
                result, _ = run_reconciliation(self, readbackOverride={key: value})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Realm reconciliation mismatch for " + key, result.stderr)

    def test_ended_sign_ins_stay_blocked_for_at_least_as_long(self):
        source = (ROOT / "apps/api/src/logout.ts").read_text()
        days = int(re.search(r"maximumSessionLifetimeSeconds = (\d+) \* 24 \* 60 \* 60;", source).group(1))
        self.assertGreaterEqual(days, DAYS)

    def test_the_label_states_the_real_length(self):
        theme = ROOT / "infra/keycloak/themes/accesslobby/login/messages/messages_en.properties"
        self.assertIn(f"\nrememberMe=Keep me signed in on this device for {DAYS} days\n", theme.read_text())


if __name__ == "__main__":
    unittest.main()

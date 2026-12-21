"""Realm refresh-token policy: every refresh token works once, in every realm."""
import json
from pathlib import Path
import re
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/keycloak/reconcile-realm.sh"


class RefreshTokenRotationTests(unittest.TestCase):
    def test_new_realms_import_single_use_refresh_tokens(self):
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertIs(realm["revokeRefreshToken"], True)
        self.assertEqual(realm["refreshTokenMaxReuse"], 0)

    def test_existing_realms_are_switched_to_single_use(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        sets = [item for call in calls if call["command"] == "update" for item in call["sets"]]
        self.assertEqual([item for item in sets if "efreshToken" in item],
                         ["revokeRefreshToken=true", "refreshTokenMaxReuse=0"])
        self.assertIn("refresh_token_rotation=true", result.stdout)

    def test_readback_that_still_allows_reuse_fails_reconciliation(self):
        for override in ({"revokeRefreshToken": False}, {"revokeRefreshToken": None},
                         {"revokeRefreshToken": "true"}, {"refreshTokenMaxReuse": 1},
                         {"refreshTokenMaxReuse": 10}, {"refreshTokenMaxReuse": None}):
            with self.subTest(override=override):
                result, _ = run_reconciliation(self, readbackOverride=override)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Realm reconciliation mismatch for " + next(iter(override)), result.stderr)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_readback_requests_both_fields(self):
        fields = re.search(r"--fields (realm,[A-Za-z,]+)", SCRIPT.read_text()).group(1).split(",")
        self.assertIn("revokeRefreshToken", fields)
        self.assertIn("refreshTokenMaxReuse", fields)


if __name__ == "__main__":
    unittest.main()

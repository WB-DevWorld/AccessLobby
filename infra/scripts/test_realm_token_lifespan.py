"""Realm access-token lifespan: one validated setting for new and existing realms.

The owner approved 900 seconds (15 minutes) on 11 December 2026 as a stop-gap
until the ADR 022 session design lands. New realms import it from the template;
existing realms receive it from reconcile-realm.sh on every iam-config run.
"""
import json
from pathlib import Path
import re
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/keycloak/reconcile-realm.sh"
DEFAULT = 900


def lifespan_writes(calls):
    return [item for call in calls if call["command"] == "update"
            for item in call["sets"] if item.startswith("accessTokenLifespan=")]


class ReconcileLifespanTests(unittest.TestCase):
    def test_unset_variable_reconciles_an_existing_300_second_realm_to_the_default(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(lifespan_writes(calls), [f"accessTokenLifespan={DEFAULT}"])
        self.assertIn(f"access_token_lifespan={DEFAULT}", result.stdout)

    def test_empty_variable_uses_the_default_like_compose_interpolation(self):
        result, calls = run_reconciliation(self, {"IAM_ACCESS_TOKEN_LIFESPAN": ""})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(lifespan_writes(calls), [f"accessTokenLifespan={DEFAULT}"])

    def test_valid_bounds_and_rollback_value_are_applied_exactly(self):
        for value in ("60", "300", "900", "3600"):
            with self.subTest(value=value):
                result, calls = run_reconciliation(self, {"IAM_ACCESS_TOKEN_LIFESPAN": value})
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(lifespan_writes(calls), [f"accessTokenLifespan={value}"])

    def test_invalid_values_refuse_before_any_admin_call(self):
        for value in ("59", "3601", "0", "-900", "0900", "900s", "15m", "9e2", "1.5",
                      " 900", "900 ", "9 00", "99999", "$(id)", "900;true", "abc"):
            with self.subTest(value=value):
                result, calls = run_reconciliation(self, {"IAM_ACCESS_TOKEN_LIFESPAN": value})
                self.assertEqual(result.returncode, 2)
                self.assertIn("IAM_ACCESS_TOKEN_LIFESPAN must be a whole number of seconds from 60 to 3600",
                              result.stderr)
                self.assertEqual(calls, [])

    def test_readback_that_differs_from_the_write_fails_reconciliation(self):
        # The engine kept the old value, a near-miss, a string, or no value at all.
        for readback in (300, 9000, 1900, "900", None):
            with self.subTest(readback=readback):
                result, calls = run_reconciliation(self, readbackOverride={"accessTokenLifespan": readback})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Realm reconciliation mismatch for accessTokenLifespan", result.stderr)
                self.assertNotIn("Realm reconciled:", result.stdout)
                self.assertEqual([row["command"] for row in calls].count("update"), 1)

    def test_readback_requests_the_lifespan_field(self):
        script = SCRIPT.read_text()
        # The realm settings readback, not the flow and required-action reads before it.
        fields = re.search(r'settings=\$\(kcadm_run get "realms/\$realm" \\\n\s+--fields ([A-Za-z,]+)', script).group(1).split(",")
        self.assertIn("accessTokenLifespan", fields)


class SetupStepLifespanTests(unittest.TestCase):
    """MFA-002: 30 minutes for one setup step, or its QR code changes under the person."""

    def test_every_run_sets_thirty_minutes_and_the_template_agrees(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        writes = [item for call in calls if call["command"] == "update"
                  for item in call["sets"] if item.startswith("accessCodeLifespanUserAction=")]
        self.assertEqual(writes, ["accessCodeLifespanUserAction=1800"])
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertEqual(realm["accessCodeLifespanUserAction"], 1800)

    def test_the_engine_default_after_the_write_fails_reconciliation(self):
        result, _ = run_reconciliation(self, readbackOverride={"accessCodeLifespanUserAction": 300})
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Realm reconciliation mismatch for accessCodeLifespanUserAction", result.stderr)

    def test_the_setup_page_says_an_earlier_code_stops_working(self):
        messages = (ROOT / "infra/keycloak/themes/accesslobby/login/messages/messages_en.properties").read_text()
        for key in ("loginTotpStep2", "loginTotpManualStep2"):
            line = re.search(rf"^{key}=(.*)$", messages, re.M).group(1)
            self.assertIn("no longer works", line)


class LifespanConsistencyTests(unittest.TestCase):
    def test_template_reconcile_and_operator_tool_share_one_default(self):
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertEqual(realm["accessTokenLifespan"], DEFAULT)
        self.assertIn('access_token_lifespan="${IAM_ACCESS_TOKEN_LIFESPAN:-900}"', SCRIPT.read_text())
        tool = (ROOT / "infra/scripts/request-fixture-recovery-email.mjs").read_text()
        self.assertIn(f"export const DEFAULT_ACCESS_TOKEN_LIFESPAN = {DEFAULT};", tool)
        self.assertNotIn("accessTokenLifespan !== 300", tool)

    def test_template_sets_no_client_override_or_longer_session_than_the_idle_default(self):
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        for client in realm["clients"]:
            self.assertNotIn("access.token.lifespan", client.get("attributes", {}), client["clientId"])
        # Session idle/max stay at engine defaults here; ADR 022 owns those values.
        for key in ("ssoSessionIdleTimeout", "ssoSessionMaxLifespan",
                    "clientSessionIdleTimeout", "clientSessionMaxLifespan"):
            self.assertNotIn(key, realm)

    def test_every_iam_config_job_passes_the_variable_with_the_same_default(self):
        line = "IAM_ACCESS_TOKEN_LIFESPAN: ${IAM_ACCESS_TOKEN_LIFESPAN:-900}"
        for path in ("compose.dokploy.yaml", "infra/compose.production.yaml", "infra/compose.local.yaml"):
            with self.subTest(path=path):
                text = (ROOT / path).read_text()
                job = text.split("\n  iam-config:\n", 1)[1]
                job = re.split(r"\n  [a-z][a-z0-9-]*:\n|\nvolumes:\n", job, maxsplit=1)[0]
                self.assertIn(line, job)
                self.assertEqual(text.count("IAM_ACCESS_TOKEN_LIFESPAN"), 2)
        self.assertIn("\nIAM_ACCESS_TOKEN_LIFESPAN=900\n", (ROOT / ".env.example").read_text())


if __name__ == "__main__":
    unittest.main()

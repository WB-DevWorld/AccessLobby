"""The email code on a new browser and the compulsory second step (SIC-001): the
installer's part, run against the real script with only kcadm replaced. The checks
themselves are Java in infra/keycloak/sign-in-checks, tested against a real
sign-in server (see the pull request that added them)."""
from pathlib import Path
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
CHECKS = ("accesslobby-new-device-code", "accesslobby-second-step-required")
ON = {"IAM_NEW_BROWSER_EMAIL_CODE": "true", "IAM_SECOND_STEP_REQUIRED": "true"}


def touching(calls):
    return [(call["command"], call["path"], call["sets"]) for call in calls
            if call["command"] in ("create", "update") and (call["path"] == "roles" or "required-action" in call["path"])]


class SignInChecksTests(unittest.TestCase):
    def test_switched_off_by_default_and_nothing_written_when_the_realm_matches(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("new_browser_code=false second_step_required=false", result.stdout)
        self.assertEqual(touching(calls), [])

    def test_switching_on_changes_only_the_two_checks(self):
        result, calls = run_reconciliation(self, ON)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("new_browser_code=true second_step_required=true", result.stdout)
        self.assertEqual(touching(calls), [
            ("update", f"authentication/required-actions/{CHECKS[0]}", ["enabled=true", "defaultAction=false", "priority=1"]),
            ("update", f"authentication/required-actions/{CHECKS[1]}", ["enabled=true", "defaultAction=false", "priority=2"])])

    def test_a_new_realm_gets_the_role_and_both_checks_switched_off(self):
        result, calls = run_reconciliation(self, signInChecks="absent")
        self.assertEqual(result.returncode, 0, result.stderr)
        made = touching(calls)
        self.assertEqual(made[0][:2], ("create", "roles"))
        self.assertIn("name=accesslobby-sign-in-check", made[0][2])
        for alias in CHECKS:
            self.assertIn(("create", "authentication/register-required-action", [f"providerId={alias}", f"name={alias}"]), made)
        # Registered checks start on; the installer switches them off, the email code first.
        self.assertEqual([item[2] for item in made if item[0] == "update"],
                         [["enabled=false", "defaultAction=false", "priority=1"],
                          ["enabled=false", "defaultAction=false", "priority=2"]])

    def test_an_image_without_the_checks_is_refused(self):
        result, _ = run_reconciliation(self, ON, signInChecks="absent",
                                       failPaths=["authentication/register-required-action"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("build the IAM image from this revision", result.stderr)

    def test_a_check_the_engine_did_not_switch_is_refused(self):
        result, _ = run_reconciliation(self, ON, ignoreWrites=[f"authentication/required-actions/{CHECKS[1]}"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("the sign-in checks do not match their switches", result.stderr)

    def test_only_true_or_false_is_accepted(self):
        for name in ON:
            with self.subTest(name=name):
                result, calls = run_reconciliation(self, {name: "yes"})
                self.assertEqual(result.returncode, 2)
                self.assertEqual(calls, [])

    def test_named_accounts_get_the_role_once_and_are_never_printed(self):
        people = {"journey@example.test": {"id": "11111111-1111-1111-1111-111111111111", "roles": []},
                  "walk@example.test": {"id": "22222222-2222-2222-2222-222222222222",
                                        "roles": ["accesslobby-sign-in-check"]}}
        result, calls = run_reconciliation(
            self, {"IAM_SIGN_IN_CHECK_ACCOUNTS": "journey@example.test,walk@example.test,gone@example.test"},
            people=people)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("sign_in_check_accounts=2/3", result.stdout)
        self.assertIn("1 of 3 sign-in check accounts were not found", result.stderr)
        self.assertNotIn("example.test", result.stdout + result.stderr)
        given = [call["args"] for call in calls if call["command"] == "add-roles"]
        self.assertEqual(len(given), 1)
        self.assertIn("11111111-1111-1111-1111-111111111111", given[0])

    def test_no_accounts_means_no_lookups(self):
        result, calls = run_reconciliation(self)
        self.assertIn("sign_in_check_accounts=0/0", result.stdout)
        self.assertFalse([call for call in calls if call["path"] == "users" or call["command"] == "add-roles"])

    def test_accounts_must_be_plain_usernames(self):
        for value in ("a b", "a;b", "a,,b", "$(x)"):
            with self.subTest(value=value):
                result, calls = run_reconciliation(self, {"IAM_SIGN_IN_CHECK_ACCOUNTS": value})
                self.assertEqual(result.returncode, 2)
                self.assertEqual(calls, [])

    def test_every_compose_file_passes_both_switches_off_by_default(self):
        for path in ("compose.dokploy.yaml", "compose.production-app.yaml",
                     "infra/compose.production.yaml", "infra/compose.local.yaml"):
            text = (ROOT / path).read_text()
            for name in ON:
                with self.subTest(path=path, name=name):
                    self.assertIn(f"{name}: ${{{name}:-false}}", text)
            self.assertIn("IAM_SIGN_IN_CHECK_ACCOUNTS: ${IAM_SIGN_IN_CHECK_ACCOUNTS:-}", text)

    def test_the_image_builds_the_checks(self):
        dockerfile = (ROOT / "infra/keycloak/Dockerfile").read_text()
        self.assertIn("providers/accesslobby-sign-in-checks.jar", dockerfile)
        services = ROOT / "infra/keycloak/sign-in-checks/src/META-INF/services/org.keycloak.authentication.RequiredActionFactory"
        self.assertEqual(services.read_text().split(), ["com.accesslobby.keycloak.signin.NewDeviceCodeFactory",
                                                        "com.accesslobby.keycloak.signin.SecondStepRequiredFactory"])

    def test_the_rule_is_ninety_days_or_two_hundred_sign_ins(self):
        source = (ROOT / "infra/keycloak/sign-in-checks/src/com/accesslobby/keycloak/signin/SecondStepRequired.java").read_text()
        self.assertIn("SIGN_INS = 200", source)
        self.assertIn("DAYS = 90", source)


if __name__ == "__main__":
    unittest.main()

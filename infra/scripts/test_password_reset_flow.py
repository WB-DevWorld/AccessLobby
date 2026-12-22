"""RST-001: a password reset ends in an ordinary sign-in, on every realm and every run.

The engine's own pages are covered by iam-operator-step-up-smoke.mjs.
"""
import tempfile
import unittest

from test_optional_sign_in_methods import Fixture, fake_shape, writes

FLOW = "reset credentials"
WANTED = ["REQUIRED,reset-credentials-choose-user,0,0", "REQUIRED,reset-credential-email,0,1",
          "REQUIRED,reset-password,0,2", "DISABLED,flow:Reset - Conditional OTP,0,3",
          "REQUIRED,conditional-user-configured,1,0", "REQUIRED,reset-otp,1,1"]


class PasswordResetFlowTests(unittest.TestCase):
    def fixture(self, **state):
        directory = tempfile.TemporaryDirectory(prefix="password-reset-")
        self.addCleanup(directory.cleanup)
        return Fixture(self, directory.name, state)

    def email_settings(self, fixture):
        state = fixture.state
        step = next(item for item in state["flows"][FLOW]["executions"] if item["provider"] == "reset-credential-email")
        return state["configs"][step["config"]]["config"]

    def reset_writes(self, calls):
        return [path for _, path in writes(calls) if FLOW in path]

    def test_the_engine_default_is_corrected_once_and_before_the_realm_can_offer_resets(self):
        fixture = self.fixture(resetFlow="engine")
        result, calls = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(fake_shape(fixture.state, FLOW), WANTED)
        self.assertEqual(self.email_settings(fixture), {"force-login": "true"})
        self.assertIn("password_reset=sign_in_again", result.stdout)
        order = [path for _, path in writes(calls)]
        self.assertLess(order.index(f"authentication/flows/{FLOW}/executions"), order.index("realms/accesslobby-first-party"))
        again, calls = fixture.run()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(self.reset_writes(calls), [])

    def test_other_settings_of_the_email_step_are_kept(self):
        fixture = self.fixture(resetFlow="cooldown")
        result, _ = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.email_settings(fixture), {"emailResendCooldownSeconds": "45", "force-login": "true"})

    def test_a_write_the_engine_did_not_keep_stops_the_deploy_before_the_realm_update(self):
        for ignored in (f"authentication/flows/{FLOW}", "authentication/config/"):
            with self.subTest(ignored=ignored):
                fixture = self.fixture(resetFlow="cooldown", ignoreWrites=[ignored])
                result, calls = fixture.run()
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("a password reset must end in a new sign-in", result.stderr)
                self.assertNotIn("realms/accesslobby-first-party", [path for _, path in writes(calls)])

    def test_another_reset_flow_is_never_changed(self):
        fixture = self.fixture(realm={"realm": "accesslobby-first-party", "browserFlow": "browser", "resetCredentialsFlow": "custom"})
        result, calls = fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("different password reset flow", result.stderr)
        self.assertEqual(writes(calls), [])


if __name__ == "__main__":
    unittest.main()

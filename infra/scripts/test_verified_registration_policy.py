"""Open sign-up must prove the mailbox (ADR 028); run against the real script."""
from pathlib import Path
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
MAIL = {"host": "smtp.example.test", "from": "no-reply@example.test"}


def updates(calls):
    return [call for call in calls if call["command"] == "update"]


class VerifiedRegistrationPolicyTests(unittest.TestCase):
    def test_open_registration_without_verification_refuses_before_any_admin_call(self):
        result, calls = run_reconciliation(self, {"PUBLIC_REGISTRATION_ENABLED": "true"})
        self.assertEqual(result.returncode, 2)
        self.assertIn("requires IAM_VERIFY_EMAIL=true", result.stderr)
        self.assertEqual(calls, [])

    def test_verification_without_mail_settings_refuses_before_the_write(self):
        for smtp in ({}, {"host": "smtp.example.test"}, {"from": "no-reply@example.test"},
                     {"host": "", "from": "no-reply@example.test"}):
            with self.subTest(smtp=smtp):
                result, calls = run_reconciliation(self, {"PUBLIC_REGISTRATION_ENABLED": "true",
                                                         "IAM_VERIFY_EMAIL": "true"}, smtpServer=smtp)
                self.assertEqual(result.returncode, 1)
                self.assertIn("requires working email settings", result.stderr)
                self.assertNotIn("example.test", result.stdout + result.stderr)
                self.assertEqual(updates(calls), [])

    def test_open_registration_with_verification_and_mail_is_reconciled(self):
        result, calls = run_reconciliation(self, {"PUBLIC_REGISTRATION_ENABLED": "true",
                                                 "IAM_VERIFY_EMAIL": "true"}, smtpServer=MAIL)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(updates(calls)), 1)
        self.assertIn("registrationAllowed=true", updates(calls)[0]["sets"])
        self.assertIn("verifyEmail=true", updates(calls)[0]["sets"])
        self.assertIn("registration=true verify_email=true", result.stdout)

    def test_closed_registration_still_reconciles_without_mail(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(len(updates(calls)), 1)

    def test_disposable_realms_need_the_explicit_opt_out(self):
        result, _ = run_reconciliation(self, {"PUBLIC_REGISTRATION_ENABLED": "true",
                                             "IAM_ALLOW_UNVERIFIED_REGISTRATION": "true"})
        self.assertEqual(result.returncode, 0, result.stderr)
        result, calls = run_reconciliation(self, {"IAM_ALLOW_UNVERIFIED_REGISTRATION": "yes"})
        self.assertEqual(result.returncode, 2)
        self.assertEqual(calls, [])

    def test_no_compose_file_offers_the_opt_out(self):
        for path in ("compose.dokploy.yaml", "infra/compose.production.yaml", "infra/compose.local.yaml"):
            self.assertNotIn("IAM_ALLOW_UNVERIFIED_REGISTRATION", (ROOT / path).read_text())

    def test_verification_link_lasts_thirty_minutes_and_is_read_back(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('attributes."actionTokenGeneratedByUserLifespan.verify-email"=1800', updates(calls)[0]["sets"])
        for attributes in ({}, {"actionTokenGeneratedByUserLifespan.verify-email": "300"}):
            with self.subTest(attributes=attributes):
                result, _ = run_reconciliation(self, readbackOverride={"attributes": attributes})
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("verification link lifespan", result.stderr)

    def test_web_flow_outlives_the_wait_for_the_email(self):
        self.assertIn("verify_link_lifespan=1800\n", (ROOT / "infra/keycloak/reconcile-realm.sh").read_text())
        self.assertIn("? 1800 : 300", (ROOT / "apps/web/lib/oidc.ts").read_text())


if __name__ == "__main__":
    unittest.main()

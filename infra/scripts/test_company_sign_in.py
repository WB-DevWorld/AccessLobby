"""Company sign-in for approved companies only (SSO-001): the real reconciliation script against the kcadm stand-in."""
import json
from pathlib import Path
import re
import unittest
import uuid

from test_own_authentication_policy import run_reconciliation, written

ROOT = Path(__file__).resolve().parents[2]
ISSUER = "https://login.acme.example/tenant-1"
SECRET = f"fixture-{uuid.uuid4().hex}"
METADATA = {"issuer": ISSUER, "authorizationUrl": f"{ISSUER}/authorize", "tokenUrl": f"{ISSUER}/token", "jwksUrl": f"{ISSUER}/keys",
            "userInfoUrl": f"{ISSUER}/me"}


def entry(slug="acme", name="Acme Ltd", issuer=ISSUER, client="accesslobby", secret=SECRET, domains="acme.example,staff.acme.example", approval="SSO-CARD-1"):
    return "|".join((slug, name, issuer, client, secret, domains, approval))


def provider(slug="acme", enabled=True, issuer=ISSUER):
    return {"alias": f"company-{slug}", "providerId": "oidc", "enabled": enabled, "config": {**METADATA, "issuer": issuer}}


class CompanySignInTests(unittest.TestCase):
    def reconcile(self, setting="", environment=None, existing=(), **state):
        rows = json.dumps(list(existing))
        state = {"providers": rows, "providersAfter": rows, "companyMetadata": {ISSUER: METADATA}, **state}
        result, calls = run_reconciliation(self, {"COMPANY_SIGN_IN_PROVIDERS": setting, **(environment or {})}, **state)
        self.assertNotIn(SECRET, result.stdout + result.stderr)
        self.assertNotIn(SECRET, json.dumps([row.get("args") for row in calls]), "a secret must not reach a command line")
        return result, calls

    def test_an_approved_company_gets_one_hidden_strict_provider(self):
        result, calls = self.reconcile(entry())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(" company_sign_in=1 ", result.stdout)
        body, = [row["body"] for row in calls if row["command"] == "company-body"]
        for key, value in {"alias": "company-acme", "displayName": "Acme Ltd", "enabled": True, "hideOnLogin": True, "storeToken": False, "linkOnly": False,
                           "addReadTokenRoleOnCreate": False, "firstBrokerLoginFlowAlias": "accesslobby-company-first",
                           "postBrokerLoginFlowAlias": "accesslobby-company-after"}.items():
            self.assertEqual(body[key], value, key)
        for key, value in {"issuer": ISSUER, "tokenUrl": METADATA["tokenUrl"], "jwksUrl": METADATA["jwksUrl"], "clientSecret": SECRET, "validateSignature": "true",
                           "useJwksUrl": "true", "pkceEnabled": "true", "pkceMethod": "S256", "syncMode": "IMPORT", "filteredByClaim": "true",
                           "claimFilterName": "email"}.items():
            self.assertEqual(body["config"][key], value, key)
        accepted = re.compile(body["config"]["claimFilterValue"].removeprefix("(?i)"), re.I)
        for email in ("ada@acme.example", "Ada@Staff.Acme.Example"):
            self.assertTrue(accepted.fullmatch(email), email)
        for email in ("ada@acmeXexample", "ada@acme.example.evil.test", "ada@notacme.example", "ada@sub.acme.example", "a@evil.test@acme.example", "a b@acme.example"):
            self.assertFalse(accepted.fullmatch(email), email)

    def test_the_first_sign_in_needs_the_existing_accounts_password_and_later_ones_its_second_step(self):
        script = (ROOT / "infra/keycloak/reconcile-realm.sh").read_text()
        first = script.split("company_first_shape='", 1)[1].split("'", 1)[0]
        after = script.split("company_after_shape='", 1)[1].split("'", 1)[0]
        self.assertIn("REQUIRED,idp-username-password-form,1,1", first)
        self.assertNotIn("idp-auto-link", first)
        for step in ("auth-otp-form", "webauthn-authenticator", "auth-recovery-authn-code-form"):
            self.assertIn(step, after)

    def test_removing_the_approval_switches_a_company_off_and_keeps_it(self):
        result, calls = self.reconcile("", existing=[provider(), provider("other", enabled=False)])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(" company_sign_in=0 ", result.stdout)
        writes = [row for row in calls if row["path"].startswith("identity-provider/") and row["command"] != "get"]
        self.assertEqual([(row["command"], row["path"], row["sets"]) for row in writes], [("update", "identity-provider/instances/company-acme", ["enabled=false"])])

    def test_a_company_that_stays_on_without_approval_fails_the_run(self):
        result, _ = self.reconcile("", existing=[provider()], ignoreWrites=["identity-provider/"])
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Realm reconciled:", result.stdout)

    def test_a_company_whose_settings_cannot_be_read_never_stops_everyone(self):
        result, _ = self.reconcile(entry(), companyMetadata={})
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(" company_sign_in=0 ", result.stdout)
        self.assertIn("is not on", result.stderr)
        # The issuer it publishes must be the one that was approved.
        result, _ = self.reconcile(entry(), companyMetadata={ISSUER: {**METADATA, "issuer": "https://other.example"}})
        self.assertIn(" company_sign_in=0 ", result.stdout)
        # An outage keeps a company that already works; a different saved issuer does not.
        result, _ = self.reconcile(entry(), companyMetadata={}, existing=[provider()])
        self.assertIn(" company_sign_in=1 ", result.stdout)
        result, _ = self.reconcile(entry(), companyMetadata={}, existing=[provider(issuer="https://old.example")])
        self.assertIn(" company_sign_in=0 ", result.stdout)

    def test_any_other_provider_still_refuses_before_a_write(self):
        for other in ({"alias": "google", "providerId": "google", "enabled": True}, {"alias": "company-acme", "providerId": "saml", "enabled": True},
                      {"alias": "company-", "providerId": "oidc", "enabled": False}):
            for rows in ([other], [provider("first"), other]):
                result, calls = self.reconcile(entry(), existing=rows)
                self.assertNotEqual(result.returncode, 0, other)
                self.assertFalse(written(calls), other)

    def test_a_mapper_added_by_hand_is_refused(self):
        result, _ = self.reconcile(entry(), companyMappers=[{"name": "made by hand"}])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("extra mappers", result.stderr)

    def test_unsafe_settings_are_refused_before_the_engine_is_contacted(self):
        bad = {
            "missing approval": entry(approval=""), "missing field": "acme|Acme", "extra field": entry() + "|x", "short name": entry(slug="Acme"),
            "plain http": entry(issuer="http://login.acme.example"), "google": entry(issuer="https://accounts.google.com"),
            "every Microsoft customer": entry(issuer="https://login.microsoftonline.com/common/v2.0"),
            "no domain": entry(domains=""), "wildcard": entry(domains="*.acme.example"), "public mail": entry(domains="gmail.com"),
            "upper case domain": entry(domains="Acme.example"), "quote in secret": entry(secret='abcdefgh"x'), "short secret": entry(secret="short"),
            "same company twice": entry() + ";" + entry(domains="two.example"), "same domain twice": entry() + ";" + entry(slug="two"), "two lines": entry() + "\n",
        }
        for name, setting in bad.items():
            with self.subTest(name):
                result, calls = self.reconcile(setting)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(calls, [])
        for environment in ({"IAM_TERMS_ACCEPTANCE_REQUIRED": "true"}, {"IAM_OPTIONAL_SIGN_IN_METHODS": "false"}):
            result, calls = self.reconcile(entry(), environment)
            self.assertNotEqual(result.returncode, 0)
            self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()

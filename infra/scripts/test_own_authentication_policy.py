"""Exercise the actual reconciliation process before/after its only realm write."""
import json
import os
from pathlib import Path
import shlex
import subprocess
import tempfile
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[2]
# Stateful stand-in for kcadm.sh shared with test_optional_sign_in_methods.py.
FAKE = ROOT / "infra/scripts/fake_kcadm.py"
DEFAULT_ACTIONS = [{"alias": alias, "enabled": True, "defaultAction": False} for alias in (
    "CONFIGURE_TOTP", "UPDATE_PASSWORD", "webauthn-register", "webauthn-register-passwordless",
    "CONFIGURE_RECOVERY_AUTHN_CODES", "delete_credential")]
WRITES = {"update", "create", "delete"}


def written(calls):
    """Write commands, leaving out the partial export: kcadm sends that read as a create."""
    return [row["command"] for row in calls
            if row["command"] in WRITES and not row["path"].endswith("/partial-export")]


def run_reconciliation(case, environment_changes=None, admin_session=False, **changes):
    """Run the real script with only kcadm replaced. Returns (result, calls)."""
    with tempfile.TemporaryDirectory(prefix="own-auth-policy-") as directory:
        fixture = Path(directory)
        # A realm imported from the template, still on the engine's 300-second
        # token default: sign-in methods are converged, so the policy guard and
        # the realm settings are the variables here (see test_optional_sign_in_methods).
        state = {"providers": "[]", "providersAfter": "[]", "storage": "[]",
                 "storageAfter": "[]", "home": os.environ.get("HOME"),
                 "realm": {"realm": "accesslobby-first-party", "accessTokenLifespan": 300},
                 "requiredActions": DEFAULT_ACTIONS,
                 "seedFromTemplate": str(ROOT / "infra/keycloak/realm.template.json")}
        state.update(changes)
        (fixture / "state.json").write_text(json.dumps(state))
        fake = fixture / "kcadm"
        fake.write_text(FAKE.read_text())
        fake.chmod(0o700)
        # Replace only the executable location; execute all production logic.
        original = (ROOT / "infra/keycloak/reconcile-realm.sh").read_text()
        script = fixture / "reconcile.sh"
        script.write_text(original.replace("kcadm=/opt/keycloak/bin/kcadm.sh",
                                           "kcadm=" + shlex.quote(str(fake))))
        environment = dict(os.environ, POLICY_FIXTURE=str(fixture),
                           IAM_ADMIN_USERNAME="fixture-admin",
                           IAM_ADMIN_PASSWORD=uuid.uuid4().hex,
                           PUBLIC_REGISTRATION_ENABLED="false",
                           IAM_VERIFY_EMAIL="false", IAM_RESET_PASSWORD_ENABLED="false")
        environment.pop("IAM_ACCESS_TOKEN_LIFESPAN", None)
        environment.update(environment_changes or {})
        if admin_session:
            # The image's helper for one shared Java process (test_admin_session).
            (fixture / "client").mkdir()
            (fixture / "client/accesslobby-admin-session.jar").touch()
            environment["SESSION_KCADM"] = str(fake)
        result = subprocess.run(["bash", str(script)], env=environment, text=True,
                                capture_output=True, timeout=15)
        log = fixture / "calls.jsonl"
        calls = [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
        for call in calls:
            if call["config"]:
                case.assertFalse(Path(call["config"]).parent.exists(),
                                 "private admin CLI state must be removed")
            case.assertTrue(call["homePreserved"], "caller home must not be reassigned")
        case.assertNotIn("private-provider-details", result.stdout + result.stderr)
        return result, calls


class OwnAuthenticationPolicyTests(unittest.TestCase):
    def run_reconciliation(self, **changes):
        return run_reconciliation(self, **changes)

    def test_empty_realm_is_reconciled_then_both_inventories_are_rechecked(self):
        result, calls = self.run_reconciliation(providers=" [ \r\n\t ] \n", storage="\n[]\r\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([row["command"] for row in calls].count("update"), 1)
        self.assertEqual(written(calls), ["update"])
        self.assertEqual([row["path"] for row in calls].count("identity-provider/instances"), 2)
        self.assertEqual([row["path"] for row in calls].count("components"), 2)

    def test_hidden_disabled_link_only_or_organization_provider_refuses_before_write(self):
        for provider in [
            {"alias": "external", "enabled": True},
            {"alias": "hidden", "enabled": True, "hideOnLogin": True},
            {"alias": "disabled", "enabled": False},
            {"alias": "link-only", "linkOnly": True},
            {"alias": "organization", "organizationId": str(uuid.uuid4())},
        ]:
            with self.subTest(provider=provider["alias"]):
                result, calls = self.run_reconciliation(providers=json.dumps([provider]))
                self.assertNotEqual(result.returncode, 0)
                self.assertFalse(set(written(calls)))
                self.assertNotIn(provider["alias"], result.stderr)

    def test_external_user_storage_refuses_before_write(self):
        result, calls = self.run_reconciliation(storage='[{"providerId":"ldap","enabled":false}]')
        self.assertNotEqual(result.returncode, 0)
        self.assertFalse(set(written(calls)))

    def test_missing_malformed_or_unavailable_inventories_fail_closed(self):
        for response in ["", "null", "{}", "[] []", "[", "ERROR", "[null]", "[\v]", "[\f]", "\v[]", "[]\f"]:
            for key in ["providers", "storage"]:
                with self.subTest(response=response, key=key):
                    result, calls = self.run_reconciliation(**{key: response})
                    self.assertNotEqual(result.returncode, 0)
                    self.assertFalse(set(written(calls)))

    def test_provider_added_during_reconciliation_prevents_success(self):
        result, calls = self.run_reconciliation(providersAfter='[{"alias":"late-provider"}]')
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual([row["command"] for row in calls].count("update"), 1)
        self.assertNotIn("Realm reconciled:", result.stdout)
        self.assertNotIn("delete", [row["command"] for row in calls])

    def test_user_storage_added_during_reconciliation_prevents_success(self):
        result, calls = self.run_reconciliation(storageAfter='[{"providerId":"late-storage"}]')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("Realm reconciled:", result.stdout)
        self.assertNotIn("delete", [row["command"] for row in calls])

    def test_fresh_import_has_no_provider_or_mapper_configuration(self):
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertEqual(realm["identityProviders"], [])
        self.assertEqual(realm["identityProviderMappers"], [])


if __name__ == "__main__":
    unittest.main()

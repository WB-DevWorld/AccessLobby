"""Optional two-step sign-in and passkeys: the realm template and the
reconciler that converges existing realms on every deploy.

The reconciler runs unchanged against a stateful stand-in for kcadm.sh
(fake_kcadm.py). The same script was also run against a real Keycloak 26.8.2;
CI repeats that on the branded image in the iam-smoke job.
"""
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import tempfile
import unittest
import uuid

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/keycloak/reconcile-realm.sh"
TEMPLATE = ROOT / "infra/keycloak/realm.template.json"
FAKE = ROOT / "infra/scripts/fake_kcadm.py"
OWNED = "accesslobby-browser"
OPTIONAL_ACTIONS = ("CONFIGURE_TOTP", "UPDATE_PASSWORD", "webauthn-register", "webauthn-register-passwordless",
                    "CONFIGURE_RECOVERY_AUTHN_CODES", "delete_credential")
WRITES = {"update", "create", "delete"}


def actions(**overrides):
    rows = [{"alias": alias, "enabled": True, "defaultAction": False} for alias in OPTIONAL_ACTIONS]
    rows += [{"alias": "VERIFY_EMAIL", "enabled": True, "defaultAction": False},
             {"alias": "TERMS_AND_CONDITIONS", "enabled": False, "defaultAction": False}]
    for row in rows:
        row.update(overrides.get(row["alias"], {}))
    return [row for row in rows if not overrides.get(row["alias"], {}).get("missing")]


def builtin_browser():
    """The engine's own flow; its shape differs between realm ages and is never read."""
    return {"browser": {"id": str(uuid.uuid4()), "topLevel": True, "executions": [
        {"id": str(uuid.uuid4()), "requirement": "ALTERNATIVE", "provider": "auth-cookie", "priority": 10}]}}


def shape(flows, alias, level=0):
    rows = []
    for index, item in enumerate(sorted(flows[alias], key=lambda e: e["priority"])):
        provider = "flow:" + item["flowAlias"] if item.get("authenticatorFlow") else item["authenticator"]
        rows.append(f'{item["requirement"]},{provider},{level},{index}')
        if item.get("authenticatorFlow"):
            rows.extend(shape(flows, item["flowAlias"], level + 1))
    return rows


def fake_shape(state, alias, level=0):
    rows = []
    for index, item in enumerate(sorted(state["flows"][alias]["executions"], key=lambda e: e["priority"])):
        provider = "flow:" + item["flow"] if item.get("flow") else item["provider"]
        rows.append(f'{item["requirement"]},{provider},{level},{index}')
        if item.get("flow"):
            rows.extend(fake_shape(state, item["flow"], level + 1))
    return rows


def script_expected_shape():
    match = re.search(r"expected_flow_shape='([^']*)'", SCRIPT.read_text())
    return match.group(1).splitlines()


class Fixture:
    def __init__(self, test, directory, state):
        self.test = test
        self.directory = Path(directory)
        base = {"providers": "[]", "providersAfter": "[]", "storage": "[]", "storageAfter": "[]",
                "home": os.environ.get("HOME"), "realm": {"realm": "accesslobby-first-party", "browserFlow": "browser"},
                "flows": builtin_browser(), "configs": {}, "requiredActions": actions()}
        base.update(state)
        (self.directory / "state.json").write_text(json.dumps(base))
        fake = self.directory / "kcadm"
        fake.write_text(FAKE.read_text())
        fake.chmod(0o700)
        # Seed template-imported state now, so a test can alter it before the run.
        subprocess.run([str(fake), "config", "truststore"], env=dict(os.environ, POLICY_FIXTURE=str(self.directory)),
                       check=True, capture_output=True, timeout=10)
        self.script = self.directory / "reconcile.sh"
        self.script.write_text(SCRIPT.read_text().replace(
            "kcadm=/opt/keycloak/bin/kcadm.sh", "kcadm=" + shlex.quote(str(fake))))

    def run(self, **environment):
        calls_file = self.directory / "calls.jsonl"
        calls_file.write_text("")
        (self.directory / "updated").unlink(missing_ok=True)
        env = dict(os.environ, POLICY_FIXTURE=str(self.directory), IAM_ADMIN_USERNAME="fixture-admin",
                   IAM_ADMIN_PASSWORD=uuid.uuid4().hex)
        for key in ("IAM_PUBLIC_ORIGIN", "IAM_OPTIONAL_SIGN_IN_METHODS"):
            env.pop(key, None)
        env.update(environment)
        result = subprocess.run(["bash", str(self.script)], env=env, text=True, capture_output=True, timeout=30)
        calls = [json.loads(line) for line in calls_file.read_text().splitlines()]
        return result, calls

    @property
    def state(self):
        return json.loads((self.directory / "state.json").read_text())

    def patch(self, change):
        state = self.state
        change(state)
        (self.directory / "state.json").write_text(json.dumps(state))


def writes(calls):
    # The realm's partial export is a read, though kcadm sends it as a create.
    return [(row["command"], row["path"]) for row in calls
            if row["command"] in WRITES and not row["path"].endswith("/partial-export")]


class OptionalSignInMethodsTests(unittest.TestCase):
    def fixture(self, **state):
        directory = tempfile.TemporaryDirectory(prefix="sign-in-methods-")
        self.addCleanup(directory.cleanup)
        return Fixture(self, directory.name, state)

    def assert_converged(self, fixture, rp_id="", passkeys=True, binding=OWNED):
        state = fixture.state
        realm = state["realm"]
        self.assertEqual(realm["browserFlow"], binding)
        self.assertEqual(realm["webAuthnPolicyPasswordlessPasskeysEnabled"], passkeys)
        self.assertEqual(realm["webAuthnPolicyPasswordlessUserVerificationRequirement"], "required")
        self.assertEqual(realm["webAuthnPolicyPasswordlessResidentKey"], "required")
        self.assertEqual(realm["webAuthnPolicyPasswordlessRpId"], rp_id)
        self.assertEqual(realm["webAuthnPolicyRpId"], rp_id)
        self.assertEqual(realm["otpPolicyType"], "totp")
        self.assertIs(realm["otpPolicyCodeReusable"], False)
        if passkeys:
            self.assertEqual(fake_shape(state, OWNED), script_expected_shape())
        rows = {row["alias"]: row for row in state["requiredActions"]}
        for alias in OPTIONAL_ACTIONS:
            self.assertEqual((rows[alias]["enabled"], rows[alias]["defaultAction"]), (True, False), alias)

    def test_existing_realm_on_the_builtin_flow_gets_the_owned_flow_then_reruns_without_flow_writes(self):
        fixture = self.fixture()
        result, calls = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("sign_in_flow=accesslobby-browser optional_sign_in_methods=true", result.stdout)
        self.assert_converged(fixture)
        config = next(item for item in fixture.state["configs"].values() if item["alias"].startswith("accesslobby-passkey"))
        self.assertEqual(config, {"alias": "accesslobby-passkey-skips-second-step",
                                  "config": {"credentials": "webauthn-passwordless", "included": "false"}})
        # The built-in flow is never edited, whatever its age.
        self.assertFalse([path for _, path in writes(calls) if "/flows/browser" in path])
        # Every requirement update keeps the execution's priority.
        for row in calls:
            if row["command"] == "update" and row["path"].endswith("/executions"):
                self.assertIn('"priority":', row["args"][row["args"].index("-b") + 1])
        again, calls = fixture.run()
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(writes(calls), [("update", "realms/accesslobby-first-party")])

    def test_realm_imported_from_the_template_is_already_converged(self):
        fixture = self.fixture(seedFromTemplate=str(TEMPLATE))
        result, calls = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(writes(calls), [("update", "realms/accesslobby-first-party")])
        self.assert_converged(fixture)

    def test_bound_owned_flow_that_drifted_is_refused_and_never_rewritten(self):
        fixture = self.fixture(seedFromTemplate=str(TEMPLATE))
        def drift(state):
            for execution in state["flows"]["accesslobby-browser-second-step"]["executions"]:
                if execution.get("provider") == "auth-otp-form":
                    execution["requirement"] = "REQUIRED"  # would force a code on everyone who set one up
        fixture.patch(drift)
        result, calls = fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs from the reviewed shape", result.stderr)
        self.assertNotIn("Realm reconciled:", result.stdout)
        self.assertFalse([w for w in writes(calls) if "authentication/flows" in w[1]])
        self.assertEqual(fixture.state["realm"]["browserFlow"], OWNED)

    def test_changed_passkey_condition_is_drift(self):
        fixture = self.fixture(seedFromTemplate=str(TEMPLATE))
        fixture.patch(lambda state: next(iter(state["configs"].values()))["config"].update(included="true"))
        result, _ = fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("differs from the reviewed shape", result.stderr)

    def test_unbound_partial_owned_flow_from_an_interrupted_run_is_rebuilt(self):
        fixture = self.fixture(failPaths=["authentication/flows/accesslobby-browser-second-step/executions/execution"])
        result, _ = fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(fixture.state["realm"]["browserFlow"], "browser", "a partial flow is never bound")
        fixture.patch(lambda state: state.pop("failPaths"))
        result, calls = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([path.split("/")[1] for command, path in writes(calls) if command == "delete"], ["flows"])
        self.assert_converged(fixture)

    def test_other_browser_binding_is_refused_before_any_write(self):
        fixture = self.fixture(realm={"realm": "accesslobby-first-party", "browserFlow": "reviewed custom flow"})
        result, calls = fixture.run()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("different browser flow", result.stderr)
        self.assertEqual(writes(calls), [])

    def test_missing_or_default_required_actions_are_registered_enabled_and_not_default(self):
        fixture = self.fixture(requiredActions=actions(
            CONFIGURE_RECOVERY_AUTHN_CODES={"missing": True}, CONFIGURE_TOTP={"defaultAction": True},
            **{"webauthn-register-passwordless": {"enabled": False}}))
        result, calls = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(("create", "authentication/register-required-action"), writes(calls))
        self.assert_converged(fixture)
        rows = {row["alias"]: row for row in fixture.state["requiredActions"]}
        self.assertFalse(rows["TERMS_AND_CONDITIONS"]["enabled"], "unrelated actions are left alone")

    def test_readback_mismatch_fails_closed(self):
        for ignored in ("authentication/required-actions/", "realms/"):
            with self.subTest(ignored=ignored):
                fixture = self.fixture(requiredActions=actions(CONFIGURE_TOTP={"enabled": False}),
                                       ignoreWrites=[ignored])
                result, _ = fixture.run()
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_operator_rollback_rebinds_the_builtin_flow_and_turns_passkeys_off(self):
        fixture = self.fixture(seedFromTemplate=str(TEMPLATE))
        def drift(state):
            state["flows"][OWNED]["executions"][0]["requirement"] = "DISABLED"
        fixture.patch(drift)  # rollback must work even when the owned flow is the problem
        result, calls = fixture.run(IAM_OPTIONAL_SIGN_IN_METHODS="false")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("optional_sign_in_methods=false", result.stdout)
        self.assert_converged(fixture, passkeys=False, binding="browser")
        self.assertIn(OWNED, fixture.state["flows"], "the owned flow is kept for review")
        self.assertFalse([w for w in writes(calls) if "authentication/flows" in w[1]])
        rerun, calls = fixture.run(IAM_OPTIONAL_SIGN_IN_METHODS="false")
        self.assertEqual(rerun.returncode, 0, rerun.stderr)
        self.assertEqual(writes(calls), [("update", "realms/accesslobby-first-party")])

    def test_rp_id_is_the_issuer_host_only(self):
        for origin, expected in [("https://iam.example.test", "iam.example.test"),
                                 ("https://IAM.Example.test:8443/", "iam.example.test"),
                                 ("http://localhost:8080", "localhost")]:
            with self.subTest(origin=origin):
                fixture = self.fixture()
                result, _ = fixture.run(IAM_PUBLIC_ORIGIN=origin)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assert_converged(fixture, rp_id=expected)

    def test_invalid_public_origin_or_switch_is_refused_before_contacting_the_engine(self):
        for name, value in [("IAM_PUBLIC_ORIGIN", "http://iam.example.test"),
                            ("IAM_PUBLIC_ORIGIN", "https://192.0.2.10"),
                            ("IAM_PUBLIC_ORIGIN", "https://iam.example.test/realms/accesslobby-first-party"),
                            ("IAM_PUBLIC_ORIGIN", "https://user@iam.example.test"),
                            ("IAM_PUBLIC_ORIGIN", "https://iam.example.test\nx"),
                            ("IAM_OPTIONAL_SIGN_IN_METHODS", "yes")]:
            with self.subTest(name=name, value=value):
                fixture = self.fixture()
                result, calls = fixture.run(**{name: value})
                self.assertEqual(result.returncode, 2)
                self.assertEqual(calls, [])


class RealmTemplateSignInTests(unittest.TestCase):
    realm = json.loads(TEMPLATE.read_text())

    def test_fresh_import_binds_the_same_owned_flow_the_reconciler_expects(self):
        flows = {flow["alias"]: flow["authenticationExecutions"] for flow in self.realm["authenticationFlows"]}
        self.assertEqual(self.realm["browserFlow"], OWNED)
        self.assertEqual(shape(flows, OWNED), script_expected_shape())
        self.assertEqual([f["alias"] for f in self.realm["authenticationFlows"] if f["topLevel"]], [OWNED])
        self.assertTrue(all(not f["builtIn"] for f in self.realm["authenticationFlows"]))
        self.assertEqual(self.realm["authenticatorConfig"], [{"alias": "accesslobby-passkey-skips-second-step",
                         "config": {"credentials": "webauthn-passwordless", "included": "false"}}])

    def test_owned_flow_has_no_broker_redirect_and_forces_nobody(self):
        providers = [item.get("authenticator") for flow in self.realm["authenticationFlows"]
                     for item in flow["authenticationExecutions"]]
        self.assertNotIn("identity-provider-redirector", providers)  # ADR 021
        self.assertNotIn("organization", providers)
        second = next(f for f in self.realm["authenticationFlows"] if f["alias"] == "accesslobby-browser-second-step")
        factors = [item for item in second["authenticationExecutions"] if not item["authenticator"].startswith("conditional-")]
        self.assertTrue(factors and all(item["requirement"] == "ALTERNATIVE" for item in factors))

    def test_import_keeps_engine_default_required_actions(self):
        # A partial requiredActions list would drop every unlisted default on import.
        self.assertNotIn("requiredActions", self.realm)
        self.assertNotIn("defaultRequiredActions", json.dumps(self.realm))

    def test_passkey_and_code_policy(self):
        self.assertIs(self.realm["webAuthnPolicyPasswordlessPasskeysEnabled"], True)
        self.assertEqual(self.realm["webAuthnPolicyPasswordlessMediation"], "conditional")
        self.assertEqual(self.realm["webAuthnPolicyPasswordlessUserVerificationRequirement"], "required")
        self.assertEqual(self.realm["webAuthnPolicyPasswordlessResidentKey"], "required")
        self.assertNotIn("webAuthnPolicyPasswordlessRequireResidentKey", self.realm, "deprecated in 26.7")
        self.assertEqual(self.realm["webAuthnPolicyPasswordlessRpId"], "")
        self.assertEqual((self.realm["otpPolicyType"], self.realm["otpPolicyAlgorithm"], self.realm["otpPolicyDigits"],
                          self.realm["otpPolicyPeriod"], self.realm["otpPolicyCodeReusable"]),
                         ("totp", "HmacSHA1", 6, 30, False))

    def test_deploy_compose_passes_the_issuer_origin_to_reconciliation(self):
        for path in ("compose.dokploy.yaml", "infra/compose.production.yaml"):
            with self.subTest(path=path):
                text = (ROOT / path).read_text()
                block = text[text.index("  iam-config:"):text.index("    volumes:", text.index("  iam-config:"))]
                self.assertIn("IAM_PUBLIC_ORIGIN: ${IAM_PUBLIC_ORIGIN:?}", block)
                self.assertIn("IAM_OPTIONAL_SIGN_IN_METHODS: ${IAM_OPTIONAL_SIGN_IN_METHODS:-true}", block)


if __name__ == "__main__":
    unittest.main()

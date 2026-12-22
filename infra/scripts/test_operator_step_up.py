"""Operator step-up (MFA-001): the reconciler gives the website client the sign-in
levels the API asks for, and takes the binding away again when it is switched off.

Runs the real script against fake_kcadm.py. iam-operator-step-up-smoke.mjs proves
the resulting sign-in on a real engine in CI.
"""
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import test_optional_sign_in_methods as shared

ON = {"OPERATOR_MFA_REQUIRED": "true"}
FLOW = "accesslobby-step-up"
FACTORS = "otp##webauthn##recovery-authn-codes##webauthn-passwordless"


def website(**values):
    return [{"id": "client-web", "clientId": "accesslobby-web", "standardFlowEnabled": True, "attributes": {}, **values}]


class OperatorStepUpTests(unittest.TestCase):
    def fixture(self, **state):
        directory = tempfile.TemporaryDirectory(prefix="operator-step-up-")
        self.addCleanup(directory.cleanup)
        return shared.Fixture(self, directory.name,
                              {"seedFromTemplate": str(shared.TEMPLATE), "clients": website(), **state})

    def binding(self, fixture):
        return fixture.state["clients"][0].get("authenticationFlowBindingOverrides", {}).get("browser")

    def step_up_writes(self, calls):
        return [write for write in shared.writes(calls) if "step-up" in write[1] or write[1] == "authentication/flows"] + \
            [(row["command"], row["path"]) for row in calls if row["command"] == "client-update"]

    def test_switched_on_binds_the_website_only_and_a_rerun_changes_nothing(self):
        fixture = self.fixture()
        result, _ = fixture.run(**ON)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(" operator_mfa=true ", result.stdout)
        state = fixture.state
        self.assertEqual(self.binding(fixture), state["flows"][FLOW]["id"])
        self.assertEqual(json.loads(state["clients"][0]["attributes"]["acr.loa.map"]), {"1": 1, "2": 2})
        self.assertEqual(state["realm"]["browserFlow"], shared.OWNED, "other apps keep the realm flow")
        configs = {item["alias"]: item["config"] for item in state["configs"].values()}
        self.assertEqual(configs["accesslobby-step-up-level-2-condition"], {"loa-condition-level": "2", "loa-max-age": "0"})
        for alias in ("accesslobby-step-up-code-already-done", "accesslobby-step-up-setup-not-needed"):
            self.assertEqual(configs[alias], {"credentials": FACTORS, "included": "false"})
        # Every way to finish a step still names itself to connected apps (ADR 035).
        for flow in ("accesslobby-step-up-second-step", "accesslobby-step-up-code", "accesslobby-step-up-first-setup"):
            for step in state["flows"][flow]["executions"]:
                if not step["provider"].startswith("conditional-"):
                    self.assertIn("default.reference.value", state["configs"][step["config"]]["config"], step["provider"])
        again, calls = fixture.run(**ON)
        self.assertEqual(again.returncode, 0, again.stderr)
        self.assertEqual(self.step_up_writes(calls), [])
        self.assertIn("sign_in_changes=0", again.stdout)

    def test_level_two_can_only_be_reached_through_a_second_step(self):
        fixture = self.fixture()
        fixture.run(**ON)
        rows = shared.fake_shape(fixture.state, "accesslobby-step-up-level-2")
        self.assertEqual(rows, [
            "REQUIRED,conditional-level-of-authentication,0,0",
            "CONDITIONAL,flow:accesslobby-step-up-code,0,1",
            "REQUIRED,conditional-user-configured,1,0", "REQUIRED,conditional-credential,1,1",
            "ALTERNATIVE,auth-otp-form,1,2", "ALTERNATIVE,webauthn-authenticator,1,3",
            "ALTERNATIVE,auth-recovery-authn-code-form,1,4",
            "ALTERNATIVE,webauthn-authenticator-passwordless,1,5",
            "CONDITIONAL,flow:accesslobby-step-up-first-setup,0,2",
            "REQUIRED,conditional-credential,1,0", "REQUIRED,auth-otp-form,1,1",
            "REQUIRED,allow-access-authenticator,0,3"])

    def test_switched_off_leaves_the_website_alone_and_unbinds_it_after_use(self):
        fixture = self.fixture()
        result, calls = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(" operator_mfa=false ", result.stdout)
        self.assertEqual(self.step_up_writes(calls), [])
        fixture.run(**ON)
        result, _ = fixture.run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNone(self.binding(fixture))
        self.assertIn(FLOW, fixture.state["flows"], "the flow is kept for review")

    def test_changed_level_or_condition_on_the_bound_flow_is_refused(self):
        for alias, key, value in (("accesslobby-step-up-level-2-condition", "loa-max-age", "36000"),
                                  ("accesslobby-step-up-code-already-done", "credentials", "password"),
                                  ("accesslobby-step-up-setup-not-needed", "included", "true")):
            with self.subTest(alias=alias):
                fixture = self.fixture()
                fixture.run(**ON)
                fixture.patch(lambda state: next(item for item in state["configs"].values()
                                                 if item["alias"] == alias)["config"].update({key: value}))
                result, calls = fixture.run(**ON)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("differs from the reviewed shape", result.stderr)
                self.assertEqual(self.step_up_writes(calls), [])

    def test_interrupted_first_run_is_never_bound_and_the_next_run_rebuilds_it(self):
        fixture = self.fixture(failPaths=["authentication/flows/accesslobby-step-up-code/executions/execution"])
        result, _ = fixture.run(**ON)
        self.assertNotEqual(result.returncode, 0)
        self.assertIsNone(self.binding(fixture))
        fixture.patch(lambda state: state.pop("failPaths"))
        result, _ = fixture.run(**ON)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.binding(fixture), fixture.state["flows"][FLOW]["id"])

    def test_someone_elses_binding_a_missing_website_and_an_ignored_write_all_stop_the_deploy(self):
        for state, message in (({"clients": website(authenticationFlowBindingOverrides={"browser": "reviewed-flow"})}, "different sign-in flow"),
                               ({"clients": []}, "needs the website client"),
                               ({"bindingIgnored": True}, "does not use the step-up flow")):
            with self.subTest(message=message):
                result, _ = self.fixture(**state).run(**ON)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_invalid_switch_is_refused_before_contacting_the_engine(self):
        result, calls = self.fixture().run(OPERATOR_MFA_REQUIRED="yes")
        self.assertEqual((result.returncode, calls), (2, []))

    def test_both_deployments_give_the_api_and_the_sign_in_engine_the_same_switch(self):
        for path in ("compose.dokploy.yaml", "infra/compose.production.yaml"):
            text = (shared.ROOT / path).read_text()
            self.assertEqual(text.count("OPERATOR_MFA_REQUIRED: ${OPERATOR_MFA_REQUIRED:-false}"), 2, path)


if __name__ == "__main__":
    unittest.main()

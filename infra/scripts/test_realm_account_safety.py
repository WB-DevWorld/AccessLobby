"""Password rules, sign-in records and the sign-up terms box (launch review A3, A8, A17)."""
import json
from pathlib import Path
import re
import unittest

from test_own_authentication_policy import run_reconciliation

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/keycloak/reconcile-realm.sh"
THEME = ROOT / "infra/keycloak/themes/accesslobby/login"
POLICY = "length(12) and maxLength(128) and notUsername and notEmail and maxAuthAge(0) and passwordBlacklist(common-passwords.txt)"


def flow(requirement="DISABLED", priority=70, terms=True):
    rows = [{"id": "form-flow", "requirement": "REQUIRED", "displayName": "registration form",
             "requirementChoices": ["REQUIRED", "DISABLED"], "authenticationFlow": True, "level": 0,
             "index": 0, "priority": 10, "providerId": "registration-page-form"},
            {"id": "user-creation", "requirement": "REQUIRED", "displayName": "Registration User Profile Creation",
             "requirementChoices": ["REQUIRED", "DISABLED"], "level": 1, "index": 0, "priority": 20,
             "providerId": "registration-user-creation"}]
    if terms:
        rows.append({"id": "terms-step", "requirement": requirement, "displayName": "Terms and conditions",
                     "requirementChoices": ["REQUIRED", "DISABLED"], "level": 1, "index": 3,
                     "priority": priority, "providerId": "registration-terms-and-conditions"})
    return rows


class RealmAccountSafetyTests(unittest.TestCase):
    def test_new_realms_import_the_password_rules_and_records(self):
        realm = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        # The common-password list comes with the first reconciliation: some fixtures import this file into the stock image.
        self.assertEqual(realm["passwordPolicy"], POLICY.partition(" and passwordBlacklist")[0])
        self.assertIs(realm["eventsEnabled"], True)
        self.assertEqual(realm["eventsExpiration"], 90 * 86400)
        self.assertIs(realm["adminEventsEnabled"], True)
        self.assertIs(realm["adminEventsDetailsEnabled"], False)
        self.assertEqual(realm["attributes"]["adminEventsExpiration"], str(365 * 86400))

    def test_existing_realms_get_the_same_rules_and_report_them(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        sets = [item for call in calls if call["command"] == "update" for item in call["sets"]]
        self.assertIn(f'passwordPolicy="{POLICY}"', sets)
        for item in ("eventsEnabled=true", "eventsExpiration=7776000", "adminEventsEnabled=true",
                     "adminEventsDetailsEnabled=false", 'attributes."adminEventsExpiration"=31536000'):
            self.assertIn(item, sets)
        self.assertIn("password_policy=set events_days=90 admin_events=true admin_events_days=365", result.stdout)
        self.assertIn("terms_required=false", result.stdout)

    def test_sign_up_needs_one_name_and_keeps_every_other_profile_rule(self):
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("registrationEmailAsUsername=true",
                      [item for call in calls if call["command"] == "update" for item in call["sets"]])
        self.assertEqual(sum(call["command"] == "profile" for call in calls), 1)

    def test_a_profile_that_still_needs_a_last_name_fails(self):
        result, _ = run_reconciliation(self, ignoreWrites=["users/profile"])
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("the last name is still required at sign-up", result.stderr)

    def test_the_reconciler_names_the_policy(self):
        self.assertIn(f"password_policy='{POLICY}'", SCRIPT.read_text())

    def test_the_image_carries_the_common_password_list(self):
        raw = (ROOT / "infra/keycloak/common-passwords.txt").read_bytes()
        words = raw.decode().splitlines()
        self.assertNotIn(b"\r", raw)
        self.assertEqual(len(set(words)), 10_000)
        self.assertEqual([word for word in words if not 12 <= len(word) <= 128 or word != word.lower() or word != word.strip()], [])
        self.assertIn("COPY --chown=1000:0 infra/keycloak/common-passwords.txt "
                      "/opt/keycloak/data/password-blacklists/common-passwords.txt",
                      (ROOT / "infra/keycloak/Dockerfile").read_text())

    def test_readback_that_lost_a_rule_fails(self):
        for override in ({"passwordPolicy": "length(8)"}, {"passwordPolicy": None},
                         {"eventsExpiration": 604800}, {"adminEventsEnabled": False},
                         {"adminEventsDetailsEnabled": True}, {"eventsEnabled": False},
                         {"attributes": {"actionTokenGeneratedByUserLifespan.verify-email": "1800"}}):
            with self.subTest(override=override):
                result, _ = run_reconciliation(self, readbackOverride=override)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("Realm reconciliation mismatch for " + next(iter(override)).replace("attributes", "adminEventsExpiration"), result.stderr)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_a_changed_email_must_be_confirmed_before_it_counts(self):
        on = {"enabled": True, "defaultAction": False, "config": {"verifyEmail": "true"}}
        # Already on (every deploy after the first): read, not rewritten.
        result, calls = run_reconciliation(self)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([call for call in calls if call["command"] == "email-action"], [])
        self.assertIn("confirmed_email_changes=true", result.stdout)
        # Off: switched on, then read back from the engine.
        result, calls = run_reconciliation(self, emailAction=dict(on, enabled=False), emailActionAfter=on)
        self.assertEqual(result.returncode, 0, result.stderr)
        written = [call["sets"] for call in calls if call["command"] == "email-action"]
        self.assertEqual(written, [["enabled=true", "defaultAction=false", "config.verifyEmail=true"]])
        after = [call["command"] for call in calls]
        self.assertIn("get", after[after.index("email-action"):])
        self.assertIn("confirmed_email_changes=true", result.stdout)
        for state in ({"emailAction": dict(on, enabled=False), "emailActionExit": 1},
                      {"emailAction": dict(on, enabled=False)},
                      {"emailAction": dict(on, defaultAction=True)}, {"emailAction": dict(on, config={})}):
            with self.subTest(state=state):
                result, _ = run_reconciliation(self, **state)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn("mismatch for confirmed email changes", result.stderr)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_connected_apps_get_limited_tokens_and_the_website_is_left_alone(self):
        def client(name, flow=True, full=True):
            return {"id": "id-" + name, "clientId": name, "standardFlowEnabled": flow, "fullScopeAllowed": full}
        kept = [client(name) for name in ("accesslobby-web", "accesslobby-api", "account", "account-console",
                                          "admin-cli", "broker", "realm-management", "security-admin-console")]
        clients = kept + [client("notes-app"), client("ready-app", full=False), client("job-only", flow=False), client("shop-app")]
        result, calls = run_reconciliation(self, clients=clients)
        self.assertEqual(result.returncode, 0, result.stderr)
        written = {call["path"]: call["sets"] for call in calls
                   if call["command"] == "client-update" and call["sets"] == ["fullScopeAllowed=false"]}
        self.assertEqual(written, {"clients/id-notes-app": ["fullScopeAllowed=false"],
                                   "clients/id-shop-app": ["fullScopeAllowed=false"]})
        self.assertIn("app_tokens=limited apps_changed=2", result.stdout)
        for state in ({"clientUpdateExit": 1}, {"clientUpdateIgnored": True}, {"clientsExit": 1}):
            with self.subTest(state=state):
                result, _ = run_reconciliation(self, clients=clients, **state)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_the_engines_own_apps_return_to_exact_addresses(self):
        page = "/realms/accesslobby-first-party/account"
        exact = [page, page + "/"] + [page + "/" + name for name in (
            "account-security/device-activity", "account-security/linked-accounts", "account-security/signing-in",
            "applications", "groups", "organizations")]
        def client(name, addresses):
            return {"id": "id-" + name, "clientId": name, "standardFlowEnabled": False, "fullScopeAllowed": False,
                    "redirectUris": addresses}
        made = [client("account", [page + "/*"]), client("account-console", [page + "/*"]),
                client("security-admin-console", ["/admin/accesslobby-first-party/console/*"]), client("notes-app", ["https://notes.example.test/*"])]
        result, calls = run_reconciliation(self, clients=made)
        self.assertEqual(result.returncode, 0, result.stderr)
        written = {call["path"]: json.loads(call["sets"][0].removeprefix("redirectUris="))
                   for call in calls if call["command"] == "client-update"}
        self.assertEqual(written, {"clients/id-account": [page + "/"], "clients/id-account-console": exact,
                                   "clients/id-security-admin-console": []})
        # Already exact, in another order: nothing is written.
        result, calls = run_reconciliation(self, clients=[client("account", [page + "/"]), client("account-console", exact[::-1])])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual([call for call in calls if call["command"] == "client-update"], [])
        result, _ = run_reconciliation(self, clients=made, clientUpdateIgnored=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("mismatch for the exact addresses of account", result.stderr)

    def test_no_app_takes_a_password_directly(self):
        template = json.loads((ROOT / "infra/keycloak/realm.template.json").read_text())
        self.assertEqual({row["clientId"]: row["directAccessGrantsEnabled"] for row in template["clients"]},
                         {"accesslobby-web": False, "accesslobby-api": False, "admin-cli": False})
        clients = [{"id": "id-" + name, "clientId": name, "standardFlowEnabled": False, "fullScopeAllowed": False,
                    "directAccessGrantsEnabled": direct}
                   for name, direct in (("admin-cli", True), ("accesslobby-api", False), ("old-job", True))]
        result, calls = run_reconciliation(self, clients=clients)
        self.assertEqual(result.returncode, 0, result.stderr)
        written = {call["path"]: call["sets"] for call in calls if call["command"] == "client-update"}
        self.assertEqual(written, {"clients/id-admin-cli": ["directAccessGrantsEnabled=false"],
                                   "clients/id-old-job": ["directAccessGrantsEnabled=false"]})
        for state in ({"clientUpdateExit": 1}, {"clientUpdateIgnored": True}):
            with self.subTest(state=state):
                result, _ = run_reconciliation(self, clients=clients, **state)
                self.assertNotEqual(result.returncode, 0)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_apps_learn_how_a_person_signed_in(self):
        # ADR 035: pwd, otp and hwk references on the sign-in steps, and the amr
        # claim on every app that signs people in, for apps' two-step reminders.
        def client(name, flow=True):
            return {"id": "id-" + name, "clientId": name, "standardFlowEnabled": flow, "fullScopeAllowed": False}
        clients = [client("accesslobby-web"), client("account-console"), client("notes-app"), client("job-only", flow=False)]
        nothing = {"scope": False, "mapper": False, "realmDefault": False, "apps": False}
        result, calls = run_reconciliation(self, clients=clients, amr=nothing, amrPreset=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        bodies = {c["path"]: c["body"] for c in calls if c["command"] == "sign-in-body"}
        references = sorted(body["config"]["default.reference.value"] for path, body in bodies.items()
                            if path.startswith("authentication/executions/"))
        self.assertEqual(references, ["hwk", "otp", "otp", "pwd"])
        self.assertTrue(all(body["config"]["default.reference.maxAge"] == "2592000" for path, body in bodies.items()
                            if path.startswith("authentication/executions/")))
        self.assertEqual(bodies["client-scopes"]["name"], "accesslobby-sign-in-methods")
        self.assertEqual(bodies["client-scopes/scope-amr/protocol-mappers/models"]["protocolMapper"], "oidc-amr-mapper")
        self.assertIn("default-default-client-scopes/scope-amr", bodies)
        app_scopes = sorted(path for path in bodies if "/default-client-scopes/" in path and path.startswith("clients/"))
        self.assertEqual(app_scopes, ["clients/id-notes-app/default-client-scopes/scope-amr"])
        self.assertIn("sign_in_methods=amr sign_in_changes=8", result.stdout)
        # Already in place: read only.
        result, calls = run_reconciliation(self, clients=clients)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("sign-in-body", [c["command"] for c in calls])
        self.assertIn("sign_in_changes=0", result.stdout)

    def test_sign_in_method_claim_fails_closed(self):
        pwd = {"id": "step-pwd", "providerId": "auth-username-password-form"}
        otp = {"id": "step-otp", "providerId": "auth-otp-form"}
        nothing = {"scope": False, "mapper": False, "realmDefault": False, "apps": False}
        builtin = {"IAM_OPTIONAL_SIGN_IN_METHODS": "false"}
        cases = [({"browserSteps": [pwd, dict(pwd, id="step-pwd-2"), otp]}, "at most one step of each kind"),
                 ({"browserSteps": [pwd, otp, dict(otp, id="step-otp-2")]}, "at most one step of each kind"),
                 ({"amrPreset": False, "amrIgnoreWrites": True}, "mismatch for sign-in method references"),
                 ({"amr": nothing, "amrIgnoreWrites": True}, "mismatch for the sign-in methods scope")]
        for state, message in cases:
            with self.subTest(message=message, state=state):
                result, _ = run_reconciliation(self, builtin if "browserSteps" in state else None, **state)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_a_flow_without_a_password_step_gets_no_claim_but_still_deploys(self):
        result, calls = run_reconciliation(self, {"IAM_OPTIONAL_SIGN_IN_METHODS": "false"},
                                           browserSteps=[{"id": "c", "providerId": "auth-cookie"}])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("no password step", result.stderr)
        self.assertFalse([c for c in calls if c["path"].startswith("authentication/executions/")])

    def test_a_drifted_reference_age_is_corrected(self):
        result, calls = run_reconciliation(self, amrAge="60")
        self.assertEqual(result.returncode, 0, result.stderr)
        updated = [c for c in calls if c["command"] == "sign-in-body" and c["path"].startswith("authentication/config/")]
        self.assertEqual(len(updated), 4)
        self.assertTrue(all(c["body"]["config"]["default.reference.maxAge"] == "2592000" for c in updated))

    def test_terms_box_is_switched_on_with_its_priority_kept(self):
        result, calls = run_reconciliation(self, {"IAM_TERMS_ACCEPTANCE_REQUIRED": "true"}, executions=flow())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("terms_required=true", result.stdout)
        flow_calls = [c for c in calls if c["path"] == "authentication/flows/registration/executions"]
        self.assertEqual([c["command"] for c in flow_calls], ["get", "update", "flow-body", "get"])

    def test_terms_box_is_switched_off_by_default(self):
        result, calls = run_reconciliation(self, executions=flow("REQUIRED"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("update", [c["command"] for c in calls if c["path"].startswith("authentication/")])

    def test_unchanged_terms_step_is_not_written(self):
        for wanted, current in (("true", "REQUIRED"), ("false", "DISABLED")):
            with self.subTest(wanted=wanted):
                result, calls = run_reconciliation(self, {"IAM_TERMS_ACCEPTANCE_REQUIRED": wanted},
                                                   executions=flow(current))
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertNotIn("update", [c["command"] for c in calls if c["path"].startswith("authentication/")])

    def test_missing_unreadable_or_unapplied_terms_step_fails_when_required(self):
        cases = [({"executions": flow(terms=False)}, "has no Terms and conditions step"),
                 ({"executions": [dict(flow()[2], priority=None)]}, "could not be read completely"),
                 ({"executions": flow(), "executionsIgnoreUpdate": True}, "mismatch for the Terms and conditions step")]
        for state, message in cases:
            with self.subTest(message=message):
                result, _ = run_reconciliation(self, {"IAM_TERMS_ACCEPTANCE_REQUIRED": "true"}, **state)
                self.assertNotEqual(result.returncode, 0)
                self.assertIn(message, result.stderr)
                self.assertNotIn("Realm reconciled:", result.stdout)

    def test_terms_flag_must_be_a_boolean(self):
        result, calls = run_reconciliation(self, {"IAM_TERMS_ACCEPTANCE_REQUIRED": "yes"})
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("update", [c["command"] for c in calls])

    def test_the_priority_sent_back_is_the_one_read(self):
        result, calls = run_reconciliation(self, {"IAM_TERMS_ACCEPTANCE_REQUIRED": "true"},
                                           executions=flow(priority=73))
        self.assertEqual(result.returncode, 0, result.stderr)
        bodies = [c["body"] for c in calls if c["command"] == "flow-body"]
        self.assertEqual(bodies, [{"id": "terms-step", "requirement": "REQUIRED", "priority": 73}])

    def test_theme_links_to_the_stable_legal_addresses_and_explains_sign_up(self):
        footer = (THEME / "footer.ftl").read_text()
        terms = (THEME / "register-commons.ftl").read_text()
        for body in (footer, terms):
            self.assertIn("/legal/terms", body)
            self.assertIn("/legal/privacy", body)
            self.assertIn("properties.appLogoOrigin", body)
        self.assertIn('name="termsAccepted"', terms)
        self.assertIn("<#if termsAcceptanceRequired??>", terms)
        template = (THEME / "template.ftl").read_text()
        self.assertIn('<#elseif pageId == "register" && !passwordRequired??>', template)
        messages = dict(line.split("=", 1) for line in (THEME / "messages/messages_en.properties").read_text().splitlines()
                        if line and not line.startswith("#"))
        for key in ("accesslobbyEmailNoteRegisterDirect", "accesslobbyTermsLink", "accesslobbyPrivacyLink",
                    "termsAcceptanceRequired", "invalidPasswordMinLengthMessage", "invalidPasswordNotEmailMessage"):
            self.assertTrue(messages.get(key), key)
        self.assertIn("{0}", messages["invalidPasswordMinLengthMessage"])


class GatewayLimitTests(unittest.TestCase):
    def test_only_the_password_and_account_form_posts_are_limited(self):
        config = (ROOT / "infra/iam-gateway/default.conf").read_text()
        posts = re.findall(r'"POST:(/realms/accesslobby-first-party/login-actions/[a-z-]+)"', config)
        self.assertEqual(sorted(posts), sorted([
            "/realms/accesslobby-first-party/login-actions/registration",
            "/realms/accesslobby-first-party/login-actions/reset-credentials",
            "/realms/accesslobby-first-party/login-actions/authenticate",
            # A company sign-in asks for a password or a second step here (SSO-001).
            "/realms/accesslobby-first-party/login-actions/first-broker-login",
            "/realms/accesslobby-first-party/login-actions/post-broker-login"]))
        self.assertIn("limit_req_status 429;", config)
        self.assertEqual(config.count("error_page 429 = @rate_limited;"), 2)

    def test_only_the_company_sign_in_paths_reach_the_broker(self):
        config = (ROOT / "infra/iam-gateway/default.conf").read_text()
        opened = re.findall(r'location ~ "(\^/realms/accesslobby-first-party/broker/[^"]+)" \{\n(.*?)\n        \}', config, re.S)
        self.assertEqual(len(opened), 1)
        pattern, body = opened[0]
        self.assertIn("limit_except GET { deny all; }", body)
        self.assertIn("rewrite ^(.*)$ $1 break;", body)
        # NGINX uses the first regular expression that matches, so this one comes before the refusal.
        self.assertLess(config.index(pattern), config.index("clients-registrations|broker) {"))
        paths = re.compile(pattern.replace(r"\z", r"\Z"))
        root = "/realms/accesslobby-first-party/broker/"
        for path in ("company-acme/login", "company-acme/endpoint", "after-first-broker-login", "after-post-broker-login"):
            self.assertTrue(paths.search(root + path), path)
        for path in ("company-acme/token", "company-acme/link", "company-acme/endpoint/logout_response", "acme/login",
                     "company-acme/login/", "company-acme/login\n", "COMPANY-acme/login", "company-/login", "google/endpoint",
                     "after-first-broker-login/x"):
            self.assertFalse(paths.search(root + path), path)

    def test_a_restarting_sign_in_service_is_explained_with_a_5xx_status(self):
        config = (ROOT / "infra/iam-gateway/default.conf").read_text()
        # A location with its own error_page inherits none, so each public sign-in location needs it.
        self.assertEqual(config.count("error_page 502 504 = @sign_in_unavailable;"), 4)
        page = config.split("location @sign_in_unavailable {", 1)[1].split("    }\n", 1)[0]
        self.assertIn("return 503 '", page)
        self.assertIn('add_header Retry-After "30" always;', page)
        self.assertIn("Your account is not affected.", page)
        self.assertNotIn("proxy_intercept_errors on", config)


if __name__ == "__main__":
    unittest.main()

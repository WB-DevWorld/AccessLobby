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
FAKE = r'''#!/usr/bin/env python3
import json, os, pathlib, sys
args = sys.argv[1:]
fixture = pathlib.Path(os.environ["POLICY_FIXTURE"])
state = json.loads((fixture / "state.json").read_text())
command = args[0]
path = args[1] if len(args) > 1 else ""
config = args[args.index("--config") + 1] if "--config" in args else None
sets = [args[i + 1] for i, value in enumerate(args[:-1]) if value == "-s"]
email_action = "authentication/required-actions/UPDATE_EMAIL"
label = "email-action" if command == "update" and path == email_action else command
if command == "update" and path.startswith("clients/"):
    label = "client-update"
amr_paths = ("authentication/flows/browser/executions", "authentication/config/", "authentication/executions/",
             "client-scopes", "default-default-client-scopes")
is_amr = path.startswith(amr_paths) or (path.startswith("clients/") and "/default-client-scopes" in path)
if is_amr and command in ("create", "update"):
    label = "sign-in-" + command
with (fixture / "calls.jsonl").open("a") as stream:
    stream.write(json.dumps({"command": label, "path": path, "config": config, "sets": sets,
        "homePreserved": os.environ.get("HOME") == state["home"]}) + "\n")
if is_amr:
    # Sign-in method references and the amr scope (ADR 035). By default the realm
    # already has them, so an ordinary run changes nothing.
    done = fixture / "amr-written.json"
    written = json.loads(done.read_text()) if done.exists() else []
    if command in ("create", "update"):
        body = args[args.index("-b") + 1] if "-b" in args else None
        if not state.get("amrIgnoreWrites"):
            written.append([command, path])
            done.write_text(json.dumps(written))
        with (fixture / "calls.jsonl").open("a") as stream:
            stream.write(json.dumps({"command": "sign-in-body", "path": path, "config": config, "homePreserved": True,
                                     "body": json.loads(body) if body else None}) + "\n")
        sys.exit(state.get("amrWriteExit", 0))
    made = lambda prefix: any(p.startswith(prefix) for _, p in written)
    have = state.get("amr", {"pwd": True, "otp": True, "scope": True, "mapper": True, "realmDefault": True, "apps": True})
    if path == "authentication/flows/browser/executions":
        steps = state.get("browserSteps", [
            {"id": "step-pwd", "providerId": "auth-username-password-form", "requirement": "REQUIRED"},
            {"id": "step-otp", "providerId": "auth-otp-form", "requirement": "ALTERNATIVE"}])
        rows = []
        for step in steps:
            row = dict(step)
            kind = {"auth-username-password-form": "pwd", "auth-otp-form": "otp"}.get(row.get("providerId"))
            if kind and (have.get(kind) or made("authentication/executions/" + row["id"])):
                row["authenticationConfig"] = "cfg-" + kind
            rows.append(row)
        print(json.dumps(rows, indent=2)); sys.exit(0)
    if path.startswith("authentication/config/"):
        kind = path.rsplit("-", 1)[-1]
        print(json.dumps({"id": "cfg-" + kind, "alias": "accesslobby-amr-" + kind,
                          "config": {"default.reference.value": kind, "default.reference.maxAge": state.get("amrAge", "2592000")}}, indent=2))
        sys.exit(0)
    if path == "client-scopes":
        rows = [{"id": "scope-x", "name": "profile"}]
        if have.get("scope") or made("client-scopes"):
            rows.append({"id": "scope-amr", "name": "accesslobby-sign-in-methods"})
        print(json.dumps(rows, indent=2)); sys.exit(0)
    if path.endswith("/protocol-mappers/models"):
        rows = [{"name": "amr", "protocolMapper": "oidc-amr-mapper", "config": {"id.token.claim": "true"}}] \
            if have.get("mapper") or made("client-scopes/scope-amr/protocol-mappers") else []
        print(json.dumps(rows, indent=2)); sys.exit(0)
    if path == "default-default-client-scopes":
        rows = [{"id": "scope-amr", "name": "accesslobby-sign-in-methods"}] \
            if have.get("realmDefault") or made("default-default-client-scopes/") else []
        print(json.dumps(rows, indent=2)); sys.exit(0)
    if path.endswith("/default-client-scopes"):
        rows = [{"id": "scope-amr", "name": "accesslobby-sign-in-methods"}] \
            if have.get("apps") or made(path + "/") else []
        print(json.dumps(rows, indent=2)); sys.exit(0)
    sys.exit(3)
if command == "config":
    if config:
        pathlib.Path(config).write_text("private-fixture-state")
    sys.exit(0)
if command == "update" and path.startswith("clients/"):
    if not state.get("clientUpdateIgnored"):
        (fixture / path.replace("/", "-")).write_text("limited")
    sys.exit(state.get("clientUpdateExit", 0))
if path == email_action:
    if command == "update":
        sys.exit(state.get("emailActionExit", 0))
    print(json.dumps(state.get("emailAction", {"alias": "UPDATE_EMAIL", "enabled": True, "defaultAction": False,
        "config": {"verifyEmail": "true"}}), indent=2))
    sys.exit(0)
if path == "authentication/flows/registration/executions":
    # The registration flow: "executions" in the state, or none at all.
    done = fixture / "executions-updated"
    if command == "update":
        done.write_text(args[args.index("-b") + 1])
        with (fixture / "calls.jsonl").open("a") as stream:
            stream.write(json.dumps({"command": "flow-body", "path": path, "config": config, "homePreserved": True,
                                     "body": json.loads(done.read_text())}) + "\n")
        sys.exit(state.get("executionsUpdateExit", 0))
    rows = json.loads(json.dumps(state.get("executions", [])))
    if done.exists() and not state.get("executionsIgnoreUpdate"):
        change = json.loads(done.read_text())
        for row in rows:
            if row.get("id") == change["id"]:
                row.update(change)
    print(json.dumps(rows, indent=2))
    sys.exit(0)
if command == "update":
    # Like kcadm -s, store JSON literals typed and anything else as a string.
    written = {}
    for item in sets:
        key, value = item.split("=", 1)
        try:
            written[key] = json.loads(value)
        except ValueError:
            written[key] = value
    # kcadm treats a quoted segment as one key; realm attributes are strings.
    prefix = 'attributes."'
    for key in [name for name in written if name.startswith(prefix)]:
        written.setdefault("attributes", {})[key[len(prefix):-1]] = str(written.pop(key))
    (fixture / "updated").write_text(json.dumps(written))
    sys.exit(0)
if command == "create" and path == "localization/en":
    (fixture / "calls.jsonl").open("a").write(json.dumps({"command": "names", "path": path, "config": config,
        "homePreserved": True, "body": json.loads(args[args.index("-b") + 1])}) + "\n")
    sys.exit(state.get("namesExit", 0))
if command != "get":
    sys.exit(3)
after = (fixture / "updated").exists()
if path == "identity-provider/instances":
    # A one-row unfiltered read proves emptiness without enumerating providers.
    if any(value not in args for value in ["first=0", "max=1"]):
        sys.exit(3)
    key = "providersAfter" if after else "providers"
elif path == "clients":
    if state.get("clientsExit"):
        sys.exit(1)
    rows = [dict(row, fullScopeAllowed=False) if (fixture / ("clients-" + str(row.get("id")))).exists() else row
            for row in state.get("clients", [])]
    print(json.dumps(rows, indent=2))
    sys.exit(0)
elif path == "components":
    if "type=org.keycloak.storage.UserStorageProvider" not in args:
        sys.exit(3)
    key = "storageAfter" if after else "storage"
else:
    # An existing realm starts with the engine default token lifespan (300 s).
    realm = {"realm": "accesslobby-first-party", "displayName": "AccessLobby",
        "displayNameHtml": "AccessLobby", "loginTheme": "accesslobby",
        "registrationAllowed": False, "verifyEmail": False,
        "resetPasswordAllowed": False, "loginWithEmailAllowed": True,
        "duplicateEmailsAllowed": False, "bruteForceProtected": True, "accessTokenLifespan": 300,
        "smtpServer": state.get("smtpServer", {})}
    if after:
        realm.update(json.loads((fixture / "updated").read_text()))
        realm.update(state.get("readbackOverride", {}))
    print(json.dumps(realm, indent=2))
    sys.exit(0)
response = state[key]
if response == "ERROR":
    print("private-provider-details", file=sys.stderr)
    sys.exit(1)
print(response)
'''


def run_reconciliation(case, environment_changes=None, **changes):
    """Run the real script with only kcadm replaced. Returns (result, calls)."""
    with tempfile.TemporaryDirectory(prefix="own-auth-policy-") as directory:
        fixture = Path(directory)
        state = {"providers": "[]", "providersAfter": "[]", "storage": "[]",
                 "storageAfter": "[]", "home": os.environ.get("HOME")}
        state.update(changes)
        (fixture / "state.json").write_text(json.dumps(state))
        fake = fixture / "kcadm"
        fake.write_text(FAKE)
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
                self.assertNotIn("update", [row["command"] for row in calls])
                self.assertNotIn(provider["alias"], result.stderr)

    def test_external_user_storage_refuses_before_write(self):
        result, calls = self.run_reconciliation(storage='[{"providerId":"ldap","enabled":false}]')
        self.assertNotEqual(result.returncode, 0)
        self.assertNotIn("update", [row["command"] for row in calls])

    def test_missing_malformed_or_unavailable_inventories_fail_closed(self):
        for response in ["", "null", "{}", "[] []", "[", "ERROR", "[null]", "[\v]", "[\f]", "\v[]", "[]\f"]:
            for key in ["providers", "storage"]:
                with self.subTest(response=response, key=key):
                    result, calls = self.run_reconciliation(**{key: response})
                    self.assertNotEqual(result.returncode, 0)
                    self.assertNotIn("update", [row["command"] for row in calls])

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

"""ADR 034: iam-config's activation worker service account, run against a fake kcadm."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/keycloak/reconcile-realm.sh"
PLACEHOLDER = "s" * 40  # A made-up value of the right shape, never a real credential.
ROLES = ["manage-clients", "manage-realm", "query-clients", "view-clients"]

FAKE = r'''#!/usr/bin/env python3
import json, os, sys
from pathlib import Path
fixture = Path(os.environ["WORKER_FIXTURE"])
state = json.loads((fixture / "state.json").read_text())
args = sys.argv[1:]
command, path = args[0], (args[1] if len(args) > 1 and not args[1].startswith("-") else "")
def opt(name):
    return args[args.index(name) + 1] if name in args else None
def save():
    (fixture / "state.json").write_text(json.dumps(state))
with (fixture / "calls.jsonl").open("a") as log:
    log.write(json.dumps({"command": command, "path": path, "args": args}) + "\n")
clients = state["clients"]
if command == "get" and path == "clients":
    wanted = [a.split("=", 1)[1] for a in args if a.startswith("clientId=")]
    rows = clients if state.get("ignoreQuery") or not wanted else [c for c in clients if c["clientId"] == wanted[0]]
    print(json.dumps([{"id": c["id"], "clientId": c["clientId"]} for c in rows], indent=2))
elif command == "create" and path == "clients":
    body = json.loads(Path(opt("-f")).read_text())
    clients.append(dict(body, id="worker-uuid")); save()
elif command == "update" and path.startswith("clients/"):
    target = next(c for c in clients if c["id"] == path.split("/")[1])
    if opt("-f"): target.update(json.loads(Path(opt("-f")).read_text()))
    for i, a in enumerate(args):
        if a == "-s": key, value = args[i + 1].split("=", 1); target[key] = value == "true" if value in ("true", "false") else value
    save()
elif command == "get" and path.startswith("clients/") and path.count("/") == 1:
    # The engine's document, printed as kcadm (Jackson) prints it.
    def jackson(value, depth=0):
        pad = "  " * depth
        if isinstance(value, dict):
            if not value:
                return "{ }"
            body = ",\n".join(f'{pad}  {json.dumps(k)} : {jackson(v, depth + 1)}' for k, v in value.items())
            return "{\n" + body + "\n" + pad + "}"
        if isinstance(value, list):
            return "[ " + ", ".join(jackson(v, depth) for v in value) + " ]" if value else "[ ]"
        return json.dumps(value)
    target = next(c for c in clients if c["id"] == path.split("/")[1])
    shown = dict(target)
    if "defaultClientScopes" in shown:
        shown["defaultClientScopes"] = ["service_account", *shown["defaultClientScopes"]]
    shown["access"] = {"view": True, "manage": True}
    print(jackson(shown))
elif command == "get" and "/scope-mappings/" in path:
    print(json.dumps([{"name": n} for n in state.get("scoped", [])], indent=2))
elif command == "get" and path.endswith("/service-account-user"):
    print(json.dumps({"id": "account-uuid"}))
elif command == "get" and "/roles/" in path:
    print(json.dumps({"id": "role-" + path.split("/")[-1], "name": path.split("/")[-1], "clientRole": True}, indent=2))
elif command == "create" and path.startswith("users/"):
    for role in json.loads(opt("-b")):
        if role["name"] not in state["assigned"]: state["assigned"].append(role["name"])
    save()
elif command == "create" and "/scope-mappings/" in path:
    state["scoped"] = sorted({*state.get("scoped", []), *[r["name"] for r in json.loads(opt("-b"))]}); save()
elif command == "get" and path.startswith("users/"):
    print(json.dumps([{"name": n} for n in state["assigned"]], indent=2))
elif command == "remove-roles":
    if not state.get("removeIgnored"): state["assigned"].remove(opt("--rolename"))
    save()
else:
    sys.exit(3)
'''


def run(secret=None, from_file=None, **state_changes):
    with tempfile.TemporaryDirectory(prefix="worker-account-") as directory:
        fixture = Path(directory)
        state = {"clients": [{"id": "rm-uuid", "clientId": "realm-management"},
                             {"id": "web-uuid", "clientId": "accesslobby-web"}], "assigned": []}
        state.update(state_changes)
        (fixture / "state.json").write_text(json.dumps(state))
        fake = fixture / "kcadm"
        fake.write_text(FAKE)
        fake.chmod(0o700)
        source = SCRIPT.read_text()
        start = source.index("# ADR 034: the private activation worker")
        end = source.index("reconcile_activation_worker\n", source.index("reconcile_activation_worker() {")) + len("reconcile_activation_worker\n")
        script = fixture / "worker.sh"
        script.write_text("set -euo pipefail\nrealm=accesslobby-first-party\numask 077\n"
                          f"kcadm_config_dir=$(mktemp -d {directory}/kc.XXXXXX)\n"
                          f'kcadm_run() {{ {fake} "$@"; }}\nkcadm_live() {{ {fake} "$@"; }}\n' + source[start:end])
        environment = dict(os.environ, WORKER_FIXTURE=str(fixture))
        environment.pop("ACTIVATION_WORKER_CLIENT_SECRET", None)
        if secret is not None:
            environment["ACTIVATION_WORKER_CLIENT_SECRET"] = secret
        environment["ACTIVATION_WORKER_SECRET_FILE"] = str(fixture / "client-secret")
        if from_file is not None:
            (fixture / "client-secret").write_text(from_file)
        result = subprocess.run(["bash", str(script)], env=environment, text=True, capture_output=True, timeout=15)
        calls = [json.loads(line) for line in (fixture / "calls.jsonl").read_text().splitlines()] \
            if (fixture / "calls.jsonl").exists() else []
        leftovers = list(Path(directory).glob("kc.*/worker-client.json"))
        return result, calls, json.loads((fixture / "state.json").read_text()), leftovers


class ActivationWorkerAccountTests(unittest.TestCase):
    def test_no_secret_creates_nothing(self):
        result, calls, state, _ = run()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("not set up", result.stdout)
        self.assertEqual([c["command"] for c in calls], ["get"])
        self.assertEqual(len(state["clients"]), 2)

    def test_removing_the_secret_switches_an_existing_account_off(self):
        existing = {"id": "worker-uuid", "clientId": "accesslobby-activation-worker", "enabled": True}
        result, _, state, _ = run(clients=[{"id": "rm-uuid", "clientId": "realm-management"}, existing], assigned=ROLES)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIs(next(c for c in state["clients"] if c["id"] == "worker-uuid")["enabled"], False)

    def test_secret_creates_a_narrow_short_lived_service_account(self):
        result, calls, state, leftovers = run(PLACEHOLDER)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Activation worker account: on", result.stdout)
        self.assertNotIn(PLACEHOLDER, result.stdout + result.stderr)
        self.assertFalse(any(PLACEHOLDER in " ".join(c["args"]) for c in calls), "secret never on a command line")
        self.assertEqual(leftovers, [], "the representation file is removed")
        worker = next(c for c in state["clients"] if c["clientId"] == "accesslobby-activation-worker")
        self.assertEqual(worker["secret"], PLACEHOLDER)
        self.assertIs(worker["serviceAccountsEnabled"], True)
        self.assertIs(worker["publicClient"], False)
        for flow in ("standardFlowEnabled", "implicitFlowEnabled", "directAccessGrantsEnabled", "fullScopeAllowed"):
            self.assertIs(worker[flow], False, flow)
        self.assertEqual(worker["attributes"]["access.token.lifespan"], "120")
        self.assertEqual(worker["attributes"]["use.refresh.tokens"], "false")
        self.assertEqual(worker["defaultClientScopes"], ["roles", "kc-admin-api"])
        self.assertEqual(sorted(state["assigned"]), ROLES)
        self.assertEqual(state["scoped"], ROLES)

    def test_the_file_the_migration_job_made_switches_the_account_on(self):
        result, calls, state, _ = run(from_file=PLACEHOLDER + "\n")
        self.assertEqual(result.returncode, 0, result.stderr)
        worker = next(c for c in state["clients"] if c["clientId"] == "accesslobby-activation-worker")
        self.assertEqual(worker["secret"], PLACEHOLDER)
        self.assertFalse(any(PLACEHOLDER in " ".join(c["args"]) for c in calls))
        damaged, calls, _, _ = run(from_file="")
        self.assertNotEqual(damaged.returncode, 0)
        self.assertEqual(calls, [])

    def test_existing_account_is_updated_and_extra_roles_are_removed(self):
        existing = {"id": "worker-uuid", "clientId": "accesslobby-activation-worker", "enabled": False, "secret": "old"}
        result, _, state, _ = run(PLACEHOLDER, clients=[{"id": "rm-uuid", "clientId": "realm-management"}, existing],
                                  assigned=["manage-users", "view-clients"])
        self.assertEqual(result.returncode, 0, result.stderr)
        worker = next(c for c in state["clients"] if c["id"] == "worker-uuid")
        self.assertIs(worker["enabled"], True)
        self.assertEqual(worker["secret"], PLACEHOLDER)
        self.assertEqual(sorted(state["assigned"]), ROLES)

    def converged_worker(self, **changes):
        worker = {"id": "worker-uuid", "clientId": "accesslobby-activation-worker",
                  "name": "AccessLobby activation worker", "enabled": True, "protocol": "openid-connect",
                  "publicClient": False, "clientAuthenticatorType": "client-secret", "secret": PLACEHOLDER,
                  "serviceAccountsEnabled": True, "standardFlowEnabled": False, "implicitFlowEnabled": False,
                  "directAccessGrantsEnabled": False, "fullScopeAllowed": False,
                  "defaultClientScopes": ["roles", "kc-admin-api"], "optionalClientScopes": [],
                  "attributes": {"access.token.lifespan": "120", "use.refresh.tokens": "false",
                                 "client_credentials.use_refresh_token": "false"}}
        worker.update(changes)
        return [{"id": "rm-uuid", "clientId": "realm-management"}, worker]

    def test_an_unchanged_account_is_only_read(self):
        # Every deploy after the first: the same secret, settings and roles.
        result, calls, state, _ = run(PLACEHOLDER, clients=self.converged_worker(), assigned=ROLES, scoped=ROLES)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("Activation worker account: on", result.stdout)
        self.assertEqual({c["command"] for c in calls}, {"get"})
        self.assertFalse(any(PLACEHOLDER in " ".join(c["args"]) for c in calls))
        self.assertNotIn(PLACEHOLDER, result.stdout + result.stderr)

    def test_any_difference_takes_the_full_path(self):
        cases = {
            "new secret": dict(clients=self.converged_worker(secret="t" * 40)),
            "switched off": dict(clients=self.converged_worker(enabled=False)),
            "public": dict(clients=self.converged_worker(publicClient=True)),
            "long tokens": dict(clients=self.converged_worker(attributes={"access.token.lifespan": "3600"})),
            "extra scope": dict(clients=self.converged_worker(defaultClientScopes=["roles", "kc-admin-api", "email"])),
            "missing scope": dict(clients=self.converged_worker(defaultClientScopes=["roles"])),
            "role scope missing": dict(clients=self.converged_worker(), scoped=ROLES[:3]),
            "extra role": dict(clients=self.converged_worker(), assigned=ROLES + ["manage-users"]),
        }
        for name, changes in cases.items():
            with self.subTest(name):
                state_changes = {"assigned": list(ROLES), "scoped": list(ROLES), **changes}
                result, calls, state, _ = run(PLACEHOLDER, **state_changes)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertIn("update", {c["command"] for c in calls})
                worker = next(c for c in state["clients"] if c["id"] == "worker-uuid")
                self.assertEqual(worker["secret"], PLACEHOLDER)
                self.assertEqual(sorted(state["assigned"]), ROLES)
                self.assertEqual(sorted(state["scoped"]), ROLES)

    def test_a_role_that_will_not_go_away_fails_the_deployment(self):
        result, _, _, _ = run(PLACEHOLDER, assigned=["manage-users"], removeIgnored=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("unexpected roles remain", result.stderr)

    def test_weak_or_unsafe_secrets_are_refused(self):
        for bad in ("short", "a" * 40 + "'", "a" * 40 + " b"):
            with self.subTest(bad=bad):
                result, calls, _, _ = run(bad)
                self.assertEqual(result.returncode, 2)
                self.assertEqual(calls, [])

    def test_an_unfiltered_client_list_never_picks_another_client(self):
        result, _, state, _ = run(PLACEHOLDER, ignoreQuery=True)
        self.assertEqual(result.returncode, 0, result.stderr)
        web = next(c for c in state["clients"] if c["clientId"] == "accesslobby-web")
        self.assertNotIn("secret", web)
        self.assertTrue(any(c["clientId"] == "accesslobby-activation-worker" for c in state["clients"]))


if __name__ == "__main__":
    unittest.main()

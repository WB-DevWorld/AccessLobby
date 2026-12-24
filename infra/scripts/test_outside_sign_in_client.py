"""EXT-003: the outside sign-in service's client in the realm, run against a fake kcadm."""
import json
import os
from pathlib import Path
import subprocess
import tempfile
import unittest

from test_activation_worker_account import FAKE, SCRIPT

ORIGIN = "https://apps.example.test"


def run(enabled, clients=(), origin=ORIGIN):
    with tempfile.TemporaryDirectory(prefix="outside-client-") as directory:
        fixture = Path(directory)
        (fixture / "state.json").write_text(json.dumps({"clients": [{"id": "web-uuid", "clientId": "accesslobby-web"}, *clients], "assigned": []}))
        fake = fixture / "kcadm"
        fake.write_text(FAKE)
        fake.chmod(0o700)
        source = SCRIPT.read_text()
        reader = source[source.index("client_uuid() {"):source.index("# True when $1 (role names")]
        start = source.index("outside_client=accesslobby-external\n")
        end = source.index("\nreconcile_outside_sign_in\n", start) + len("\nreconcile_outside_sign_in\n")
        script = fixture / "outside.sh"
        script.write_text(f"set -euo pipefail\nrealm=accesslobby-first-party\numask 077\nkcadm_config_dir={directory}\n"
                          f'outside_apps="$1"\noutside_origin="$2"\nkcadm_run() {{ {fake} "$@"; }}\n' + reader + source[start:end])
        result = subprocess.run(["bash", str(script), enabled, origin], env=dict(os.environ, WORKER_FIXTURE=directory),
                                text=True, capture_output=True, timeout=15)
        calls = [json.loads(line)["command"] for line in (fixture / "calls.jsonl").read_text().splitlines()]
        state = json.loads((fixture / "state.json").read_text())
        return result, calls, next((c for c in state["clients"] if c["clientId"] == "accesslobby-external"), None)


def settings(enabled, origin):
    """The checks at the top of the real script, which stop it before it reads or writes anything."""
    environment = dict(os.environ, IAM_ADMIN_USERNAME="a", IAM_ADMIN_PASSWORD="b", OUTSIDE_APPS_ENABLED=enabled, OUTSIDE_SIGN_IN_ORIGIN=origin)
    return subprocess.run(["bash", str(SCRIPT)], env=environment, text=True, capture_output=True, timeout=15)


class OutsideSignInClientTests(unittest.TestCase):
    def test_off_by_default_creates_nothing(self):
        result, calls, client = run("false")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIsNone(client)
        self.assertEqual(calls, ["get"])
        self.assertIn('outside_apps="${OUTSIDE_APPS_ENABLED:-false}"', SCRIPT.read_text())

    def test_on_makes_one_public_client_with_exact_addresses(self):
        result, _, client = run("true")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(client["redirectUris"], [f"{ORIGIN}/signed-in"])
        self.assertEqual(client["webOrigins"], [])
        self.assertEqual(client["attributes"]["pkce.code.challenge.method"], "S256")
        self.assertEqual(client["attributes"]["backchannel.logout.url"], f"{ORIGIN}/accesslobby-signed-out")
        self.assertEqual(client["attributes"]["use.refresh.tokens"], "false")
        for grant in ("implicitFlowEnabled", "directAccessGrantsEnabled", "serviceAccountsEnabled", "fullScopeAllowed"):
            self.assertIs(client[grant], False, grant)
        self.assertEqual((client["defaultClientScopes"], client["optionalClientScopes"]), (["basic", "acr", "profile", "email"], []))
        self.assertNotIn("secret", client)

    def test_a_changed_address_and_a_hand_made_change_are_put_right(self):
        old = {"id": "outside-uuid", "clientId": "accesslobby-external", "enabled": False, "redirectUris": ["https://old.example.test/*"], "directAccessGrantsEnabled": True}
        result, calls, client = run("true", [old])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(calls, ["get", "update"])
        self.assertEqual((client["id"], client["enabled"], client["redirectUris"], client["directAccessGrantsEnabled"]),
                         ("outside-uuid", True, [f"{ORIGIN}/signed-in"], False))

    def test_switching_off_stops_an_existing_client(self):
        result, _, client = run("false", [{"id": "outside-uuid", "clientId": "accesslobby-external", "enabled": True}])
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIs(client["enabled"], False)

    def test_a_wrong_switch_or_address_stops_the_job_first(self):
        for enabled, origin in (("yes", ORIGIN), ("true", ""), ("true", "http://apps.example.test"), ("true", f"{ORIGIN}/"),
                                ("true", f"{ORIGIN}/x"), ("true", "https://*.example.test"), ("true", f'{ORIGIN}","x":"'), ("true", "https://a@b.test")):
            with self.subTest(enabled=enabled, origin=origin):
                result = settings(enabled, origin)
                self.assertEqual(result.returncode, 2, result.stderr)
                self.assertIn("OUTSIDE_APPS_ENABLED", result.stderr)


if __name__ == "__main__":
    unittest.main()

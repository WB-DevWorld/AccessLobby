"""The Dokploy services of three-server production are made once, complete and without leaking a secret."""
import json
from pathlib import Path
import re
import tempfile
import unittest

import setup_three_servers as setup

ROOT = Path(__file__).resolve().parents[2]
SETTINGS = {
    "dokploy": "https://dokploy.example.test", "project": "Three servers", "source": "a" * 40, "ref": "release",
    "servers": {n: {"dokploy": f"machine-{n}", "private": f"10.77.0.1{n}"} for n in "123"},
    "hosts": {"web": "app.example.test", "accounts": "accounts.example.test", "api": "api.example.test"},
    "images": {name: f"ghcr.io/wb-devworld/x@sha256:{'b' * 64}" for names in setup.IMAGES.values() for name in names},
}


class FakeDokploy:
    def __init__(self):
        self.project, self.rows, self.writes = None, {}, []

    def __call__(self, method, body=None, **query):
        if body is not None:
            self.writes.append(method)
        if method == "server.all":
            return [{"name": f"machine-{n}", "serverId": f"s{n}"} for n in "123"]
        if method == "project.all":
            return [self.project] if self.project else []
        if method == "project.create":
            self.project = {"name": body["name"], "environments": [{"name": "production", "environmentId": "e"}]}
        elif method == "environment.one":
            return {"environmentId": "e", "compose": [{"name": row["name"], "composeId": key} for key, row in self.rows.items()]}
        elif method == "compose.create":
            key = f"c{len(self.rows)}"
            self.rows[key] = {**body, "composeId": key, "env": None, "mounts": [], "domains": [], "composeStatus": "idle"}
            return {"composeId": key}
        elif method == "compose.one":
            return json.loads(json.dumps(self.rows[query["composeId"]]))
        elif method == "compose.update":
            self.rows[body["composeId"]].update(body)
        elif method == "mounts.create":
            self.rows[body["serviceId"]]["mounts"].append(body)
        elif method == "domain.create":
            self.rows[body["composeId"]]["domains"].append(body)
        else:
            raise AssertionError(method)


class SetupTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.certificates = Path(folder.name)
        for kind, names in setup.FILES.items():
            (self.certificates / kind).mkdir()
            for name in names:
                (self.certificates / kind / name).write_text(f"{kind} {name}")
        self.dokploy, self.said = FakeDokploy(), []

    def apply(self):
        setup.apply(self.dokploy, SETTINGS, self.certificates, self.said.append)

    def envs(self):
        return {row["name"]: setup.parse_env(row["env"]) for row in self.dokploy.rows.values()}

    def test_every_value_the_compose_files_require_is_set(self):
        self.apply()
        for kind, number in setup.SERVICES:
            text = (ROOT / f"compose.production-{setup.COMPOSE[kind]}.yaml").read_text(encoding="utf-8")
            required = set(re.findall(r"\$\{(\w+):\?", text))
            with self.subTest(service=f"{kind}-{number}"):
                self.assertEqual(required - set(self.envs()[f"{kind}-{number}"]), set())

    def test_the_result_is_as_planned_and_a_second_run_changes_nothing(self):
        self.apply()
        self.assertTrue(setup.report(self.dokploy, SETTINGS, self.said.append))
        before, self.dokploy.writes = json.dumps(self.dokploy.rows), []
        self.apply()
        self.assertEqual((json.dumps(self.dokploy.rows), self.dokploy.writes), (before, []))

    def test_both_application_servers_and_both_databases_share_their_secrets(self):
        self.apply()
        envs = self.envs()
        for name, kinds in setup.SECRETS.items():
            values = {env.get(name) for service, env in envs.items() if service.split("-")[0] in kinds}
            self.assertEqual(len(values), 1, name)
            self.assertTrue(values.pop())
            self.assertFalse([service for service, env in envs.items() if service.split("-")[0] not in kinds and name in env], name)

    def test_an_interrupted_run_is_finished_with_the_same_secrets(self):
        self.apply()
        first = self.envs()
        last = next(key for key, row in self.dokploy.rows.items() if row["name"] == "application-2")
        del self.dokploy.rows[last]
        self.assertFalse(setup.report(self.dokploy, SETTINGS, self.said.append))
        self.apply()
        self.assertEqual(self.envs(), first)

    def test_a_new_release_changes_only_the_source_and_the_images(self):
        self.apply()
        row = next(row for row in self.dokploy.rows.values() if row["name"] == "application-1")
        row["env"] += "\nADDED_BY_HAND=kept=yes"
        before = self.envs()
        images = {name: value.replace("b" * 64, "c" * 64) for name, value in SETTINGS["images"].items()}
        settings = {**SETTINGS, "source": "d" * 40, "ref": "next", "images": images}
        self.assertFalse(setup.report(self.dokploy, settings, self.said.append))
        setup.release(self.dokploy, settings, self.said.append)
        self.assertTrue(setup.report(self.dokploy, settings, self.said.append))
        for service, env in self.envs().items():
            changed = {name for name in env if env[name] != before[service].get(name)}
            kind = service.split("-")[0]
            self.assertEqual(changed, {*setup.IMAGES[kind], *(["GIT_SHA"] if kind == "application" else [])}, service)
        self.dokploy.writes = []
        setup.release(self.dokploy, settings, self.said.append)
        self.assertEqual(self.dokploy.writes, [])

    def test_different_secrets_stop_the_run(self):
        self.apply()
        row = next(row for row in self.dokploy.rows.values() if row["name"] == "application-1")
        row["env"] = re.sub(r"SESSION_SECRET=.*", "SESSION_SECRET=other", row["env"])
        with self.assertRaises(setup.Problem):
            self.apply()

    def test_nothing_said_contains_a_secret_or_a_key(self):
        self.apply()
        setup.report(self.dokploy, SETTINGS, self.said.append)
        said = "\n".join(self.said)
        for env in self.envs().values():
            for name in setup.SECRETS:
                self.assertNotIn(env.get(name, "never"), said)
        self.assertNotIn(".key ", said)

    def test_a_deployment_is_followed_to_its_own_end(self):
        for end in ("done", "error", "cancelled"):
            answers = [["old"], ["old", "running"], ["old", end]]
            call = lambda method, body=None, **_: None if body else [
                {"deploymentId": str(n), "status": "done" if status == "old" else status} for n, status in enumerate(answers.pop(0))]
            with self.subTest(end=end):
                if end == "done":
                    setup.deploy(call, "c", "voter-1", wait=lambda _: None, say=self.said.append)
                    self.assertIn("voter-1: installed", self.said)
                else:
                    with self.assertRaises(setup.Problem):
                        setup.deploy(call, "c", "voter-1", wait=lambda _: None, say=self.said.append)

    def test_each_server_gets_one_collector_and_the_password_is_never_said(self):
        self.apply()
        before, started = self.envs(), []

        def dokploy(method, body=None, **query):
            if method == "compose.deploy":
                started.append(body["composeId"])
            elif method == "deployment.allByCompose":
                return [{"deploymentId": "d", "status": "done"}] if query["composeId"] in started else []
            else:
                return self.dokploy(method, body, **query)
        settings = {**SETTINGS, "monitoring": {"ref": "main", "write_url": "https://ops.example.test/api/v1/write"}}
        for password in ("", "short", "two words that are long enough"):
            with self.assertRaises(setup.Problem):
                setup.monitoring(dokploy, settings, password, self.said.append)
        self.assertEqual(self.envs(), before)
        password = "p" * 32
        setup.monitoring(dokploy, settings, password, self.said.append)
        started.clear()
        setup.monitoring(dokploy, settings, password, self.said.append)
        self.assertEqual(len(started), 3)
        collectors = {name: env for name, env in self.envs().items() if name not in before}
        self.assertEqual({name: env["AGENT_SERVER_NAME"] for name, env in collectors.items()},
                         {f"collector-{n}": f"accesslobby-production-{n}" for n in "123"})
        self.assertEqual({row["name"]: row["serverId"] for row in self.dokploy.rows.values() if row["name"] in collectors},
                         {f"collector-{n}": f"s{n}" for n in "123"})
        self.assertNotIn(password, "\n".join(self.said))
        self.assertTrue(setup.report(self.dokploy, SETTINGS, self.said.append))

    def test_both_databases_get_the_same_storage_and_one_encryption_key_for_good(self):
        self.apply()
        before = self.envs()
        with tempfile.TemporaryDirectory() as folder:
            file, beside = Path(folder, "key.txt"), Path(folder, "AccessLobby encryption key.txt")
            lines = ["bucket=accesslobby-test", "region=eu-test-1", "endpoint=https://s3.example.test", "keyID=0011223344", "applicationKey=K00secretsecretsecret="]
            file.write_text("\n".join(lines[:4]), encoding="utf-8")
            with self.assertRaises(setup.Problem):
                setup.archive(self.dokploy, SETTINGS, file, self.said.append)
            self.assertEqual((self.envs(), beside.exists()), (before, False))
            file.write_text("\n".join(lines) + "\n", encoding="utf-8")
            setup.archive(self.dokploy, SETTINGS, file, self.said.append)
            after, encryption = self.envs(), beside.read_text(encoding="utf-8").strip()
            for service, env in after.items():
                added = {name: value for name, value in env.items() if before[service].get(name) != value}
                self.assertEqual(added, {"ARCHIVE_S3_PREFIX": "accesslobby-test/accesslobby", "ARCHIVE_S3_ENDPOINT": "https://s3.example.test",
                                         "ARCHIVE_S3_REGION": "eu-test-1", "ARCHIVE_S3_KEY_ID": "0011223344", "ARCHIVE_S3_SECRET": "K00secretsecretsecret=",
                                         "ARCHIVE_ENCRYPTION_KEY": encryption} if service.startswith("database") else {}, service)
            beside.unlink()  # The owner has put it in the password manager.
            self.dokploy.writes = []
            setup.archive(self.dokploy, SETTINGS, file, self.said.append)
            self.assertEqual((self.envs(), self.dokploy.writes), (after, []))
            beside.write_text("0" * 64, encoding="utf-8")
            with self.assertRaises(setup.Problem):
                setup.archive(self.dokploy, SETTINGS, file, self.said.append)
        said = "\n".join(self.said)
        self.assertNotIn(encryption, said)
        self.assertNotIn("K00secret", said)
        self.assertTrue(setup.report(self.dokploy, SETTINGS, self.said.append))

    def test_a_missing_certificate_leaves_nothing_half_made(self):
        (self.certificates / "voter/voter.key").unlink()
        with self.assertRaises(FileNotFoundError):
            self.apply()
        self.assertEqual(self.dokploy.writes, [])


if __name__ == "__main__":
    unittest.main()

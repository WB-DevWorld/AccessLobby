#!/usr/bin/env python3
"""Source checks for AccessLobby stacks that share a Dokploy host with other projects."""
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[2]


def services(name):
    text = (ROOT / name).read_text(encoding="utf-8")
    body = re.split(r"(?m)^\S", text.split("services:\n", 1)[1], maxsplit=1)[0]
    parts = re.split(r"(?m)^  ([a-z][a-z0-9-]*):\n", body)
    return dict(zip(parts[1::2], parts[2::2]))


class DokployComposeIsolationTests(unittest.TestCase):
    def test_web_reaches_only_this_projects_api(self):
        stack = services("compose.dokploy.yaml")
        self.assertIn("API_INTERNAL_URL: http://accesslobby-api:3001\n", stack["web"])
        self.assertIn("    networks:\n      backend:\n        aliases: [accesslobby-api]\n", stack["api"])
        self.assertIn("    networks: [backend]\n", stack["web"])

    def test_api_reads_only_this_projects_sign_in_metrics(self):
        stack = services("compose.dokploy.yaml")
        self.assertIn("IAM_METRICS_URL: http://accesslobby-iam:9000/metrics\n", stack["api"])
        self.assertIn("aliases: [accesslobby-iam]\n", stack["iam"])

    def test_every_public_server_outlives_the_proxys_idle_connections(self):
        """Traefik keeps an idle connection for 90 seconds and doesn't repeat a lost POST."""
        found = [re.findall(r"(?m)^    keepalive_timeout (\d+)s;$", (ROOT / "infra/iam-gateway/default.conf").read_text(encoding="utf-8")),
                 [int(value) // 1000 for value in re.findall(r"server\.keepAliveTimeout = ([\d_]{4,});", (ROOT / "apps/api/src/idle-connections.ts").read_text(encoding="utf-8"))]]
        for name in ("compose.dokploy.yaml", "compose.production-app.yaml"):
            found.append(re.findall(r'(?m)^      KEEP_ALIVE_TIMEOUT: "(\d+)000"$', services(name)["web"]))
        for values in found:
            self.assertEqual(len(values), 1, found)
            self.assertGreater(int(values[0]), 90)

    def test_the_api_ends_itself_when_a_container_is_stopped(self):
        """A container's first program ignores the signal that NestJS otherwise sends to itself."""
        self.assertIn("app.enableShutdownHooks(undefined, { useProcessExit: true });\n", (ROOT / "apps/api/src/main.ts").read_text(encoding="utf-8"))

    def test_consumers_have_a_fixed_memory_limit(self):
        for name, expected in (("compose.consumer.dokploy.yaml", 1), ("compose.enben-staging.dokploy.yaml", 1)):
            stack = services(name)
            self.assertEqual(len(stack), expected, name)
            for service, text in stack.items():
                with self.subTest(file=name, service=service):
                    memory = re.findall(r"(?m)^    mem_limit: (\d+[mg])$", text)
                    self.assertEqual(len(memory), 1)
                    self.assertEqual(re.findall(r"(?m)^    memswap_limit: (\d+[mg])$", text), memory)

    def test_every_container_on_a_server_has_a_log_limit(self):
        files = [*ROOT.glob("compose*.yaml"), *ROOT.glob("infra/**/compose*.yaml")]
        # Used on a developer's computer and in CI only.
        skipped = {"infra/compose.local.yaml", "infra/compose.iam-build.yaml"}
        names = {str(path.relative_to(ROOT)) for path in files} - skipped
        self.assertGreaterEqual(len(names), 9)
        for name in sorted(names):
            text = (ROOT / name).read_text(encoding="utf-8")
            shared = 'x-logging: &logging\n  driver: json-file\n  options: {max-size: "10m", max-file: "3"}\n' in text
            database = shared and re.search(r"(?m)^x-database: &database\n(?:  .*\n)*?  logging: \*logging\n", text)
            own = re.compile(r'    logging:\n      driver: json-file\n      options: \{ ?max-size: "?10m"?, max-file: "3" ?\}\n')
            for service, body in services(name).items():
                with self.subTest(file=name, service=service):
                    self.assertTrue((shared and "    logging: *logging\n" in body) or own.search(body) or
                                    (database and "    <<: *database\n" in body))


if __name__ == "__main__":
    unittest.main()

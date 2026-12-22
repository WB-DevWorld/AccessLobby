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

    def test_consumers_have_a_fixed_memory_limit(self):
        for name, expected in (("compose.consumer.dokploy.yaml", 1), ("compose.enben-staging.dokploy.yaml", 1)):
            stack = services(name)
            self.assertEqual(len(stack), expected, name)
            for service, text in stack.items():
                with self.subTest(file=name, service=service):
                    memory = re.findall(r"(?m)^    mem_limit: (\d+[mg])$", text)
                    self.assertEqual(len(memory), 1)
                    self.assertEqual(re.findall(r"(?m)^    memswap_limit: (\d+[mg])$", text), memory)


if __name__ == "__main__":
    unittest.main()

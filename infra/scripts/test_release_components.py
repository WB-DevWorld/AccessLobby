import json
from pathlib import Path
import re
import tempfile
import unittest

import release_components as components

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = (ROOT / ".github/workflows/release-components.yml").read_text(encoding="utf-8")
DIGEST, CONFIG = "sha256:" + "1" * 64, "sha256:" + "2" * 64


def package(name, version="1.0.0", group=None, kind="npm"):
    value = {"type": "library", "name": name, "version": version, "purl": f"pkg:{kind}/{name}@{version}"}
    return {**value, "group": group} if group else value


class ComponentListTest(unittest.TestCase):
    def setUp(self):
        self.image = {"role": "iam-gateway", "reference": "ghcr.io/wb-devworld/accesslobby-iam-gateway@" + DIGEST,
                      "manifest": {"configDigest": CONFIG}}
        self.list = {"bomFormat": "CycloneDX", "specVersion": "1.7", "serialNumber": "urn:uuid:1", "vulnerabilities": [],
                     "metadata": {"component": {"properties": [
                         {"name": "aquasecurity:trivy:RepoDigest", "value": self.image["reference"]},
                         {"name": "aquasecurity:trivy:ImageID", "value": CONFIG}]}},
                     "components": [{"type": "operating-system", "name": "alpine", "version": "3.24.4"},
                                    package("nginx", kind="apk")]}

    def check(self, wanted=(("nginx", None),)):
        return components.checked(json.dumps(self.list).encode(), self.image, set(wanted))

    def refuses(self, code, **kwargs):
        with self.assertRaisesRegex(components.scanner.Refusal, code):
            self.check(**kwargs)

    def test_accepts_the_list_and_claims_nothing_about_weaknesses(self):
        value, count = self.check()
        self.assertEqual(count, 1)
        self.assertNotIn("vulnerabilities", value)

    def test_refuses_a_list_of_another_image(self):
        for position in (0, 1):
            with self.subTest(position=position):
                self.setUp()
                self.list["metadata"]["component"]["properties"][position]["value"] = "sha256:" + "3" * 64
                self.refuses("component_list_of_another_image")

    def test_refuses_an_incomplete_list(self):
        self.refuses("component_list_incomplete", wanted={("nginx", "9.9.9")})
        self.refuses("component_list_incomplete", wanted={("jose", None)})
        del self.list["components"][1]["version"]
        self.refuses("component_list_incomplete")
        self.setUp()
        del self.list["components"][0]
        self.refuses("component_list_incomplete")

    def test_refuses_what_github_could_not_sign(self):
        self.list["padding"] = "x" * components.MAX_LIST
        self.refuses("component_list_size_invalid")
        self.setUp()
        del self.list["serialNumber"]
        self.refuses("component_list_invalid")

    def test_knows_npm_and_maven_names(self):
        self.list["components"] += [package("core", "12.7.2", "@nestjs"),
                                    package("keycloak-core", "26.8.4", "org.keycloak", "maven")]
        self.check({("@nestjs/core", "12.7.2"), ("org.keycloak:keycloak-core", "26.8.4")})

    def test_writes_one_file_for_each_image(self):
        with tempfile.TemporaryDirectory() as folder:
            output = Path(folder) / "lists"
            summary = components.write_lists({"images": [self.image]}, None, output, ROOT,
                                             read=lambda *_: json.dumps(self.list).encode())
            self.assertEqual(summary, [("iam-gateway", DIGEST, 1)])
            self.assertEqual([path.name for path in output.iterdir()], ["iam-gateway.cdx.json"])

    def test_every_role_has_something_we_know_is_inside(self):
        for role in components.scanner.ROLES:
            self.assertTrue(components.expected(ROOT, role), role)


class WorkflowTest(unittest.TestCase):
    def test_only_the_job_without_repository_code_can_sign(self):
        listing, signing = WORKFLOW.split("\n  sign:\n")
        for right in ("id-token: write", "attestations: write"):
            self.assertNotIn(right, listing)
            self.assertIn(right, signing)
        self.assertNotIn("actions/checkout@", signing)
        self.assertNotIn("infra/", signing)
        self.assertNotRegex(WORKFLOW, r"(contents|packages|actions): write")

    def test_starts_only_after_a_published_release_of_main(self):
        self.assertIn("workflows: [Publish immutable images]\n    types: [completed]\n    branches: [main]", WORKFLOW)
        self.assertNotRegex(WORKFLOW, r"pull_request|workflow_dispatch")
        self.assertIn("github.event.workflow_run.head_repository.full_name == github.repository", WORKFLOW)
        self.assertIn("github.event.workflow_run.head_sha == github.sha", WORKFLOW)
        self.assertEqual(re.findall(r"\n\s+ref: (.+)", WORKFLOW), ["${{ github.sha }}"])

    def test_signs_and_reads_back_all_five_images(self):
        names = re.findall(r"subject-name: ghcr\.io/wb-devworld/accesslobby-(\S+)\n\s+subject-digest: "
                           r"\$\{\{ needs\.list\.outputs\.(\w+) \}\}\n\s+sbom-path: components/(\S+)\.cdx\.json", WORKFLOW)
        self.assertEqual({name for name, _, _ in names}, set(components.scanner.ROLES))
        for name, output, file in names:
            self.assertEqual((name.replace("-", "_"), name), (output, file))
        read_back = re.search(r"for role in (.+); do", WORKFLOW)[1].split()
        self.assertEqual(set(read_back), set(components.scanner.ROLES))

    def test_a_failure_before_a_pipe_fails_the_step(self):
        # Without pipefail, "| tee" reports success for a command that failed.
        for step in WORKFLOW.split("\n        run: |\n")[1:]:
            if re.search(r"[^|]\|[^|]", step.split("\n      - ")[0]):
                self.assertTrue(step.startswith("          set -euo pipefail\n"), step[:200])


if __name__ == "__main__":
    unittest.main()

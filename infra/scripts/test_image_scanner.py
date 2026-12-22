"""image_scanner.sh runs a cached scanner only when it is the pinned one (DEL-003)."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "infra/scripts/image_scanner.sh"
COMMIT = re.search(r"^commit=([0-9a-f]{40})$", SCRIPT.read_text(), re.M)[1]
GOOD, BAD = b"reviewed scanner\n", b"other scanner\n"
GIT = f"""#!/bin/bash
[ "$1" = init ] && mkdir -p "${{@: -1}}"
case "$*" in *rev-parse*) echo {COMMIT};; esac
exit 0
"""
GO = """#!/bin/bash
echo "$1 $2" >> "$(dirname "$0")/calls"
while [ $# -gt 0 ]; do [ "$1" = -o ] && cp "$(dirname "$0")/built" "$2"; shift; done
exit 0
"""


class ImageScannerTests(unittest.TestCase):
    def scan(self, cached=None, built=GOOD, link=False, **change):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            workspace, runner, tools = base / "workspace", base / "runner", base / "tools"
            for path in (workspace / "infra/scripts", workspace / "infra/toolchains", runner, tools):
                path.mkdir(parents=True)
            (workspace / "infra/scripts/audit_go_toolchain.py").write_text("")
            (workspace / "infra/toolchains/image-scanner.sha256").write_text(hashlib.sha256(GOOD).hexdigest() + "\n")
            for name, text in (("git", GIT), ("go", GO)):
                (tools / name).write_text(text)
                (tools / name).chmod(0o755)
            (tools / "built").write_bytes(built)
            (tools / "calls").write_text("")
            cache = runner / "accesslobby-image-scanner-cache"
            if cached is not None:
                cache.mkdir()
                target = base / "elsewhere" if link else cache / "trivy"
                target.write_bytes(cached)
                if link:
                    (cache / "trivy").symlink_to(target)
            env = {"PATH": f"{tools}:{os.environ['PATH']}", "GITHUB_ACTIONS": "true", "CI": "true", "RUNNER_OS": "Linux",
                   "RUNNER_ENVIRONMENT": "github-hosted", "RUNNER_TEMP": str(runner), "GITHUB_WORKSPACE": str(workspace),
                   "GITHUB_OUTPUT": str(base / "output"), "ACCESSLOBBY_AUDIT_GO": str(tools / "go"), "GOROOT": str(tools), **change}
            result = subprocess.run(["bash", str(SCRIPT)], env=env, capture_output=True, text=True)
            scanner, kept, output = runner / "accesslobby-image-audit-tool/bin/trivy", cache / "trivy", base / "output"
            return {"code": result.returncode, "log": result.stdout, "built": "build " in (tools / "calls").read_text(),
                    "verified": "mod verify" in (tools / "calls").read_text(),
                    "scanner": scanner.read_bytes() if scanner.exists() else None,
                    "cache": kept.read_bytes() if kept.exists() else None,
                    "output": output.read_text() if output.exists() else ""}

    def test_the_pinned_binary_is_reused_without_a_build(self):
        found = self.scan(cached=GOOD)
        self.assertEqual((found["code"], found["built"], found["scanner"], found["output"]), (0, False, GOOD, ""))

    def test_a_missing_binary_is_built_and_kept(self):
        found = self.scan()
        self.assertEqual((found["code"], found["built"], found["verified"]), (0, True, True))
        self.assertEqual((found["scanner"], found["cache"], found["output"]), (GOOD, GOOD, "rebuilt=true\n"))

    def test_a_wrong_or_linked_cached_binary_is_never_used(self):
        for options in ({"cached": BAD}, {"cached": b""}, {"cached": GOOD, "link": True}):
            with self.subTest(options=options):
                found = self.scan(**options)
                self.assertEqual((found["code"], found["built"], found["scanner"], found["cache"]), (0, True, GOOD, GOOD))
                self.assertIn("::warning title=Image scanner rebuilt::", found["log"])

    def test_a_build_that_misses_the_pin_is_reported_and_never_kept(self):
        found = self.scan(built=BAD)
        self.assertEqual((found["code"], found["scanner"], found["cache"], found["output"]), (0, BAD, None, ""))
        self.assertIn(hashlib.sha256(BAD).hexdigest(), found["log"])

    def test_runs_only_on_a_hosted_runner(self):
        self.assertNotEqual(self.scan(cached=GOOD, RUNNER_ENVIRONMENT="self-hosted")["code"], 0)

    def test_the_pin_and_the_reviewed_commit_are_the_audit_s(self):
        self.assertRegex((ROOT / "infra/toolchains/image-scanner.sha256").read_text(), r"\A(?!0{64})[0-9a-f]{64}\n\Z")
        self.assertIn(f'SCANNER_COMMIT = "{COMMIT}"', (ROOT / "infra/scripts/container_image_audit.py").read_text())

    def test_both_workflows_use_it_and_only_publishing_keeps_a_copy(self):
        for name, saves in (("ci.yml", 0), ("publish.yml", 1)):
            text = (ROOT / ".github/workflows" / name).read_text()
            with self.subTest(name=name):
                self.assertEqual(text.count("run: bash infra/scripts/image_scanner.sh\n"), 1)
                self.assertEqual(text.count("actions/cache/restore@"), 1)
                self.assertEqual(text.count("actions/cache/save@"), saves)
                self.assertNotIn("aquasecurity/trivy.git", text)


if __name__ == "__main__":
    unittest.main()

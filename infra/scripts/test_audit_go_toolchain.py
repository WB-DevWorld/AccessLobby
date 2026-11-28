"""Source-only fake archive/process tests: no real compiler download or execution."""
from contextlib import redirect_stdout
from copy import deepcopy
import hashlib
import io
import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import urllib.error

from infra.scripts import audit_go_toolchain as audit

ROOT = Path(__file__).resolve().parents[2]
SECRET = "PRIVATE_TOKEN=must-not-be-forwarded"


def fake_archive(path, *, extra=None, version="go1.27.4"):
    items = [("go/VERSION", (version + "\ntime 2026-11-10T00:00:00Z\n").encode(), 0o644),
             ("go/bin/go", b"synthetic compiler bytes; never executed", 0o755)]
    with tarfile.open(path, "w:gz") as target:
        for name, contents, mode in items:
            member = tarfile.TarInfo(name); member.size = len(contents); member.mode = mode
            target.addfile(member, io.BytesIO(contents))
        if extra:
            target.addfile(extra, io.BytesIO(b"x" * extra.size) if extra.isreg() else None)
    compiler = deepcopy(audit.selection(ROOT)["go"])
    compiler.update(size=path.stat().st_size, sha256=hashlib.sha256(path.read_bytes()).hexdigest())
    return compiler


def setup_fixture(folder):
    base = Path(folder)
    root, temp = base / "candidate", base / "runner-temp"
    root.mkdir(); temp.mkdir()
    env_file, path_file = temp / "github-env", temp / "github-path"
    env_file.touch(mode=0o600); path_file.touch(mode=0o600)
    env = {"GITHUB_ENV": str(env_file), "GITHUB_PATH": str(path_file), "GITHUB_SHA": "a" * 40,
           "GITHUB_RUN_ID": "123", "GITHUB_RUN_ATTEMPT": "2"}
    archive = base / "synthetic.tar.gz"
    manifest = deepcopy(audit.selection(ROOT)); manifest["go"] = fake_archive(archive)
    return root, temp, env, archive, manifest


def fake_download(archive):
    return lambda compiler, destination: shutil.copyfile(archive, destination)


class SelectionTests(unittest.TestCase):
    def test_pinned_official_sources_checksum_and_actual_scanner_requirement(self):
        value = audit.selection(ROOT)
        self.assertEqual(value["go"]["version"], "go1.27.4")
        self.assertEqual(value["go"]["sha256"], "7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840")
        self.assertEqual(value["go"]["size"], 70680823)
        self.assertEqual(value["scanner"]["minimumGo"], "1.27.0")
        self.assertIsNone(value["scanner"]["toolchainDirective"])
        self.assertFalse(value["localQualification"]["compilerExecuted"])

    def test_changed_selection_refuses_before_any_download(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder); path = root / audit.MANIFEST_PATH; path.parent.mkdir(parents=True)
            value = audit.selection(ROOT); value["go"]["url"] = "https://other.test/compiler"
            path.write_text(json.dumps(value))
            with self.assertRaisesRegex(audit.guard.Refusal, "go_selection_manifest_changed"):
                audit.selection(root)

    def test_local_cli_or_arbitrary_options_never_execute_or_download(self):
        for args in (["audit"], ["audit", "--url", "https://other.test"]):
            with patch.dict(os.environ, {}, clear=True), patch.object(audit.sys, "argv", args), \
                 patch.object(audit, "download", side_effect=AssertionError("must not download")), \
                 patch.object(audit.subprocess, "run", side_effect=AssertionError("must not execute")), \
                 redirect_stdout(io.StringIO()):
                self.assertEqual(audit.main(), 1)

    def test_both_workflows_use_shared_verified_binding_and_keep_every_go_invocation_local(self):
        text = Path(__file__).with_name('audit-go-toolchain-workflows.patch').read_text()
        added = '\n'.join(line[1:] for line in text.splitlines() if line.startswith('+') and not line.startswith('+++'))
        self.assertEqual(added.count('run: python3 infra/scripts/audit_go_toolchain.py\n'), 2)
        self.assertEqual(added.count('audit_go_toolchain.py" --verify'), 2)
        self.assertEqual(added.count('run: python3 infra/scripts/audit_go_toolchain.py --cleanup'), 2)
        self.assertNotIn('command -v go', added)
        for line in added.splitlines():
            if '"$go_bin" ' in line:
                for expected in ('env -i ', 'GOTOOLCHAIN=local', 'GOWORK=off', 'GOENV=off', 'GOROOT="$GOROOT"'):
                    self.assertIn(expected, line)


class ArchiveTests(unittest.TestCase):
    def test_verified_small_regular_archive_extracts_only_under_owned_tree(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder); tool = base / "tool"; tool.mkdir(mode=0o700)
            path = base / "fixture.tar.gz"; compiler = fake_archive(path)
            audit.extract(path, tool, compiler)
            self.assertEqual((tool / "go/VERSION").read_text().splitlines()[0], "go1.27.4")
            self.assertTrue((tool / "go/bin/go").stat().st_mode & 0o100)

    def test_checksum_mismatch_never_reaches_tar_parser(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder); tool = base / "tool"; tool.mkdir(mode=0o700)
            path = base / "fixture.tar.gz"; compiler = fake_archive(path); compiler["sha256"] = "f" * 64
            with patch.object(audit.tarfile, "open", side_effect=AssertionError("must not parse")):
                with self.assertRaisesRegex(audit.guard.Refusal, "go_archive_checksum_mismatch"):
                    audit.extract(path, tool, compiler)
            self.assertEqual(list(tool.iterdir()), [])

    def test_traversal_absolute_link_special_duplicate_or_expansion_refuse_before_writing(self):
        for kind in ("traversal", "absolute", "symlink", "hardlink", "special", "duplicate", "expansion"):
            with tempfile.TemporaryDirectory() as folder:
                base = Path(folder); tool = base / "tool"; tool.mkdir(mode=0o700)
                member = tarfile.TarInfo("go/unsafe")
                if kind == "traversal": member.name = "go/../../outside"
                if kind == "absolute": member.name = "/tmp/outside"
                if kind == "symlink": member.type, member.linkname = tarfile.SYMTYPE, "../../outside"
                if kind == "hardlink": member.type, member.linkname = tarfile.LNKTYPE, "../../outside"
                if kind == "special": member.type = tarfile.FIFOTYPE
                if kind == "duplicate": member.name = "go/VERSION"
                path = base / "fixture.tar.gz"; compiler = fake_archive(path, extra=member)
                with patch.object(audit, "MAX_EXTRACTED_BYTES", 1 if kind == "expansion" else 1024 * 1024 * 1024):
                    with self.subTest(kind=kind), self.assertRaises(audit.guard.Refusal):
                        audit.extract(path, tool, compiler)
                self.assertEqual(list(tool.iterdir()), [])

    def test_wrong_version_refuses_without_compiler_execution(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder); tool = base / "tool"; tool.mkdir(mode=0o700)
            path = base / "fixture.tar.gz"; compiler = fake_archive(path, version="go1.26.11")
            with patch.object(audit, "execute_go", side_effect=AssertionError("must not execute")):
                with self.assertRaisesRegex(audit.guard.Refusal, "go_archive_version_invalid"):
                    audit.extract(path, tool, compiler)


class Response:
    def __init__(self, value):
        self.data, self.status, self.headers = io.BytesIO(value), 200, {"Content-Length": str(len(value))}
    def __enter__(self): return self
    def __exit__(self, *args): self.data.close()
    def read(self, size): return self.data.read(size)


class DownloadTests(unittest.TestCase):
    def test_stream_checksum_and_size_are_verified_without_auth_proxy_or_redirect(self):
        raw = b"source-only fake bytes"
        compiler = deepcopy(audit.selection(ROOT)["go"])
        compiler.update(size=len(raw), sha256=hashlib.sha256(raw).hexdigest())
        calls, builders = [], []
        class Opener:
            def open(self, request, **kwargs):
                calls.append(request); return Response(raw)
        def builder(*args): builders.extend(args); return Opener()
        with tempfile.TemporaryDirectory() as folder, patch.object(audit.urllib.request, "build_opener", side_effect=builder):
            destination = Path(folder) / "archive"
            with patch.dict(os.environ, {"GITHUB_TOKEN": SECRET, "HTTPS_PROXY": "https://private.test"}):
                audit.download(compiler, destination)
            self.assertEqual(destination.read_bytes(), raw)
        self.assertEqual(calls[0].full_url, compiler["url"])
        self.assertIsNone(calls[0].get_header("Authorization"))
        self.assertIsNone(calls[0].get_header("Cookie"))
        self.assertEqual(builders[0].proxies, {})
        self.assertIsInstance(builders[1], audit.NoRedirect)

    def test_redirect_or_bad_checksum_is_fixed_failure_with_no_execution(self):
        compiler = deepcopy(audit.selection(ROOT)["go"])
        class Opener:
            def open(self, request, **kwargs):
                raise urllib.error.HTTPError(request.full_url, 302, SECRET, {"Location": "https://other.test"}, io.BytesIO())
        with tempfile.TemporaryDirectory() as folder, patch.object(audit.urllib.request, "build_opener", return_value=Opener()):
            with self.assertRaisesRegex(audit.guard.Refusal, "^go_archive_download_failed$"):
                audit.download(compiler, Path(folder) / "archive")
            self.assertEqual(list(Path(folder).iterdir()), [])


class CompilerTests(unittest.TestCase):
    def test_exact_absolute_compiler_runs_only_with_local_off_environment_outside_candidate(self):
        with tempfile.TemporaryDirectory() as folder:
            tool = Path(folder)
            def run(args, **kwargs):
                self.assertEqual(args, [str(tool / "go/bin/go"), "version"])
                self.assertEqual(kwargs["cwd"], tool)
                env = kwargs["env"]
                self.assertEqual((env["GOTOOLCHAIN"], env["GOWORK"], env["GOENV"]), ("local", "off", "off"))
                self.assertEqual(env["GOROOT"], str(tool / "go"))
                self.assertNotIn("GITHUB_TOKEN", env); self.assertNotIn("GOFLAGS", env)
                return subprocess.CompletedProcess(args, 0, b"go version go1.27.4 linux/amd64\n", b"")
            with patch.dict(os.environ, {"GITHUB_TOKEN": SECRET, "GOTOOLCHAIN": "auto", "GOFLAGS": SECRET}), \
                 patch.object(audit.subprocess, "run", side_effect=run):
                self.assertEqual(audit.execute_go(tool, ["version"]), b"go version go1.27.4 linux/amd64\n")

    def test_wrong_actual_version_or_root_is_not_accepted(self):
        compiler = audit.selection(ROOT)["go"]
        with patch.object(audit, "execute_go", return_value=b"go version go1.26.11 linux/amd64\n"):
            with self.assertRaisesRegex(audit.guard.Refusal, "go_compiler_version_mismatch"):
                audit.verified_compiler(Path("/fixed-owned-tool"), compiler)
        with patch.object(audit, "execute_go", side_effect=[b"go version go1.27.4 linux/amd64\n", b"/other/go\n"]):
            with self.assertRaisesRegex(audit.guard.Refusal, "go_compiler_root_mismatch"):
                audit.verified_compiler(Path("/fixed-owned-tool"), compiler)


class LifecycleTests(unittest.TestCase):
    def test_simulated_install_publishes_exact_job_bindings_then_verifies_and_cleans_owned_tree(self):
        with tempfile.TemporaryDirectory() as folder:
            root, temp, env, archive, manifest = setup_fixture(folder)
            with patch.object(audit, "download", side_effect=fake_download(archive)), \
                 patch.object(audit, "verified_compiler", return_value="go version go1.27.4 linux/amd64"):
                audit.install(root, env, temp, manifest)
                bindings = dict(line.split("=", 1) for line in Path(env["GITHUB_ENV"]).read_text().splitlines())
                verify_env = {**env, **bindings, "PATH": Path(env["GITHUB_PATH"]).read_text().strip() + ":/usr/bin:/bin"}
                self.assertEqual(audit.verify(root, verify_env, temp, manifest), "go version go1.27.4 linux/amd64")
            tool = temp / audit.TOOL_DIRECTORY
            report = json.loads((root / "artifacts/audit-go-toolchain/report.json").read_text())
            self.assertFalse(report["cleanupObserved"])
            self.assertEqual(bindings["ACCESSLOBBY_AUDIT_GO"], str(tool / "go/bin/go"))
            self.assertEqual(bindings["GOTOOLCHAIN"], "local")
            self.assertFalse((tool / "verified-go.tar.gz").exists())
            audit.cleanup(root, temp, manifest)
            self.assertFalse(tool.exists())
            self.assertTrue(json.loads((root / "artifacts/audit-go-toolchain/report.json").read_text())["cleanupObserved"])

    def test_changed_compiler_refuses_before_execution_and_owned_cleanup_still_works(self):
        with tempfile.TemporaryDirectory() as folder:
            root, temp, env, archive, manifest = setup_fixture(folder)
            with patch.object(audit, "download", side_effect=fake_download(archive)), patch.object(audit, "verified_compiler", return_value="safe"):
                audit.install(root, env, temp, manifest)
            bindings = dict(line.split("=", 1) for line in Path(env["GITHUB_ENV"]).read_text().splitlines())
            (temp / audit.TOOL_DIRECTORY / "go/bin/go").write_text("changed fixture")
            with patch.object(audit, "verified_compiler", side_effect=AssertionError("must not execute")):
                with self.assertRaisesRegex(audit.guard.Refusal, "go_compiler_binding_changed"):
                    audit.verify(root, {**env, **bindings, "PATH": str(temp / audit.TOOL_DIRECTORY / "go/bin")}, temp, manifest)
            audit.cleanup(root, temp, manifest)

    def test_failed_download_cleans_fresh_tree_and_never_executes_compiler(self):
        with tempfile.TemporaryDirectory() as folder:
            root, temp, env, _, manifest = setup_fixture(folder)
            with patch.object(audit, "download", side_effect=audit.guard.Refusal("go_archive_checksum_mismatch")), \
                 patch.object(audit, "verified_compiler", side_effect=AssertionError("must not execute")):
                with self.assertRaises(audit.guard.Refusal): audit.install(root, env, temp, manifest)
            self.assertFalse((temp / audit.TOOL_DIRECTORY).exists())
            value = json.loads((root / "artifacts/audit-go-toolchain/report.json").read_text())
            self.assertEqual(value["result"], "FAIL"); self.assertTrue(value["cleanupObserved"])
            self.assertEqual(Path(env["GITHUB_ENV"]).read_text(), "")

    def test_cleanup_refuses_replaced_or_symlinked_owned_directory(self):
        with tempfile.TemporaryDirectory() as folder:
            root, temp, env, archive, manifest = setup_fixture(folder)
            with patch.object(audit, "download", side_effect=fake_download(archive)), patch.object(audit, "verified_compiler", return_value="safe"):
                audit.install(root, env, temp, manifest)
            tool = temp / audit.TOOL_DIRECTORY; original = temp / "saved-owned-tool"
            tool.rename(original); tool.symlink_to(original, target_is_directory=True)
            with self.assertRaises(audit.guard.Refusal): audit.cleanup(root, temp, manifest)
            self.assertTrue(original.is_dir())


if __name__ == "__main__":
    unittest.main()

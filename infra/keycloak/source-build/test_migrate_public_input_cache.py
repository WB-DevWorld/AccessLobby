import hashlib
import io
import json
import os
from pathlib import Path
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

import migrate_public_input_cache as migration


class PublicInputCacheMigrationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.repository = self.root / "checkout"
        hashes = {}
        for name in migration.BASELINE_HASHES:
            body = ("owned public migration manifest fixture: " + name).encode()
            target = self.repository / name
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(body)
            hashes[name] = hashlib.sha256(body).hexdigest()
        pins = patch.object(migration, "BASELINE_HASHES", hashes)
        pins.start()
        self.addCleanup(pins.stop)
        self.runner = self.root / "runner-temp"
        self.runner.mkdir(mode=0o700)
        self.owner = self.runner / "accesslobby-iam-build"
        self.owner.mkdir(mode=0o700)
        self.cache = self.owner / "cache"
        self.cache.mkdir(mode=0o700)
        self.partial = self.cache / "partial-public-input"
        self.partial.write_bytes(b"incomplete transport bytes")
        self.marker = self.owner / "preserved-owner-file"
        self.marker.write_bytes(b"preserve owner directory")
        self.primary = "iam-public-inputs-v1-Linux-X64-" + "a" * 64
        self.environment = {"AL_IAM_CACHE_OUTCOME": "success", "AL_IAM_CACHE_MATCHED_KEY": self.primary,
                            "AL_IAM_CACHE_PRIMARY_KEY": self.primary,
                            "RUNNER_OS": "Linux", "RUNNER_ARCH": "X64", "RUNNER_TEMP": str(self.runner)}

    def validate(self, **changes):
        return migration.validate_restore({**self.environment, **changes}, self.repository)

    def cli(self, arguments, environment=None):
        stdout, stderr = io.StringIO(), io.StringIO()
        with patch.object(migration, "ROOT", self.repository), redirect_stdout(stdout), redirect_stderr(stderr):
            code = migration.main(arguments, self.environment if environment is None else environment)
        return code, stdout.getvalue(), stderr.getvalue()

    def test_current_exact_baseline_exact_and_empty_cold_miss(self):
        for key, result in [(self.primary, "current_exact"), (migration.BASELINE_CACHE_KEY, "baseline_exact"), ("", "cold_miss")]:
            with self.subTest(result=result):
                self.assertEqual(self.validate(AL_IAM_CACHE_MATCHED_KEY=key), result)
                self.assertTrue(self.partial.exists())

    def test_baseline_output_is_exact_and_each_original_hash_is_required(self):
        self.assertEqual(self.cli(["baseline"]), (0, "baseline_cache_compatible=true\n", ""))
        for name in migration.BASELINE_HASHES:
            path = self.repository / name
            original = path.read_bytes()
            with self.subTest(input=name):
                path.write_bytes(original + b"\n")
                self.assertEqual(self.cli(["baseline"]), (0, "baseline_cache_compatible=false\n", ""))
                with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_baseline_refused$"):
                    self.validate(AL_IAM_CACHE_MATCHED_KEY=migration.BASELINE_CACHE_KEY)
                # New inputs may still use their exact current policy key or download cold.
                self.assertEqual(self.validate(), "current_exact")
                self.assertEqual(self.validate(AL_IAM_CACHE_MATCHED_KEY=""), "cold_miss")
                path.write_bytes(original)

    def test_missing_original_input_disables_baseline(self):
        (self.repository / next(iter(migration.BASELINE_HASHES))).unlink()
        self.assertEqual(self.cli(["baseline"]), (0, "baseline_cache_compatible=false\n", ""))

    def test_nonregular_or_oversized_manifest_disables_baseline_without_blocking(self):
        path = self.repository / next(iter(migration.BASELINE_HASHES))
        original = path.read_bytes()
        outside = self.root / "preserved-original"
        outside.write_bytes(original)
        for kind in ["link", "fifo", "oversized"]:
            with self.subTest(kind=kind):
                path.unlink()
                if kind == "link":
                    path.symlink_to(outside)
                elif kind == "fifo":
                    os.mkfifo(path)
                else:
                    with path.open("wb") as output:
                        output.truncate(1024 * 1024 + 1)
                self.assertFalse(migration.baseline_compatible(self.repository))
                path.unlink()
                path.write_bytes(original)
        self.assertEqual(outside.read_bytes(), original)

    def test_unexpected_full_or_prefix_matches_are_refused_before_any_cleanup(self):
        for key in [self.primary + "-suffix", migration.BASELINE_CACHE_KEY + "-suffix", "iam-public-inputs-v1-Linux-X64-",
                    "iam-public-inputs-v1-Linux-X64-" + "b" * 64, "PRIVATE-KEY\nSENTINEL"]:
            for outcome in ["success", "failure"]:
                with self.subTest(key=key, outcome=outcome):
                    with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_key_refused$"):
                        self.validate(AL_IAM_CACHE_MATCHED_KEY=key, AL_IAM_CACHE_OUTCOME=outcome)
                    self.assertTrue(self.partial.exists())

    def test_baseline_requires_original_linux_x64_platform(self):
        for system, architecture in [("Linux", "ARM64"), ("Windows", "X64"), ("macOS", "ARM64")]:
            primary = f"iam-public-inputs-v1-{system}-{architecture}-" + "a" * 64
            with self.subTest(platform=(system, architecture)):
                with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_baseline_refused$"):
                    self.validate(RUNNER_OS=system, RUNNER_ARCH=architecture, AL_IAM_CACHE_PRIMARY_KEY=primary,
                                  AL_IAM_CACHE_MATCHED_KEY=migration.BASELINE_CACHE_KEY)

    def test_invalid_environment_or_primary_cannot_turn_baseline_into_current(self):
        changes = [{"AL_IAM_CACHE_OUTCOME": "skipped"}, {"AL_IAM_CACHE_OUTCOME": ""},
                   {"RUNNER_OS": ""}, {"RUNNER_ARCH": ""}, {"AL_IAM_CACHE_PRIMARY_KEY": ""},
                   {"AL_IAM_CACHE_PRIMARY_KEY": "PRIVATE-PRIMARY"},
                   {"AL_IAM_CACHE_PRIMARY_KEY": migration.BASELINE_CACHE_KEY, "AL_IAM_CACHE_MATCHED_KEY": migration.BASELINE_CACHE_KEY}]
        for changed in changes:
            with self.subTest(changed=changed), self.assertRaises(migration.MigrationRefused):
                self.validate(**changed)
            self.assertTrue(self.partial.exists())
        for name in ["AL_IAM_CACHE_OUTCOME", "AL_IAM_CACHE_MATCHED_KEY", "AL_IAM_CACHE_PRIMARY_KEY", "RUNNER_OS", "RUNNER_ARCH"]:
            environment = dict(self.environment)
            del environment[name]
            with self.subTest(missing=name), self.assertRaises(migration.MigrationRefused):
                migration.validate_restore(environment, self.repository)

    def test_failed_partial_restore_discards_only_fixed_owned_cache(self):
        outside = self.root / "unrelated-cache"
        outside.mkdir()
        marker = outside / "private-sentinel"
        marker.write_bytes(b"preserve unrelated bytes")
        (self.cache / "external-link").symlink_to(outside, target_is_directory=True)
        environment = {**self.environment, "AL_IAM_CACHE_OUTCOME": "failure", "AL_IAM_CACHE_MATCHED_KEY": "",
                       "AL_IAM_CACHE_DIR": str(outside)}
        self.assertEqual(migration.validate_restore(environment, self.repository), "failed_restore_discarded")
        self.assertFalse(self.cache.exists())
        self.assertEqual(marker.read_bytes(), b"preserve unrelated bytes")
        self.assertEqual(self.marker.read_bytes(), b"preserve owner directory")
        self.assertTrue(self.runner.is_dir())
        # Repeating cleanup after an empty failed restore creates no cache directory.
        self.assertEqual(migration.validate_restore(environment, self.repository), "failed_restore_discarded")
        self.assertFalse(self.cache.exists())

    def test_wrong_ownership_refuses_cleanup_without_removing_any_input(self):
        actual = os.geteuid()
        with patch.object(migration.os, "geteuid", return_value=actual + 1):
            with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_cleanup_refused$"):
                self.validate(AL_IAM_CACHE_OUTCOME="failure")
        self.assertTrue(self.partial.exists())

    def test_unprotected_parent_or_missing_private_parent_is_refused(self):
        self.owner.chmod(0o755)
        with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_cleanup_refused$"):
            self.validate(AL_IAM_CACHE_OUTCOME="failure")
        self.owner.chmod(0o700)
        self.runner.chmod(0o777)
        with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_cleanup_refused$"):
            self.validate(AL_IAM_CACHE_OUTCOME="failure")
        self.runner.chmod(0o700)
        self.assertTrue(self.partial.exists())
        untouched = self.root / "unrelated-runner"
        untouched.mkdir(mode=0o700)
        with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_cleanup_refused$"):
            self.validate(AL_IAM_CACHE_OUTCOME="failure", RUNNER_TEMP=str(untouched))
        self.assertEqual(list(untouched.iterdir()), [])

    def test_links_in_cache_parent_or_runner_ancestry_are_refused(self):
        for selected in [self.cache, self.owner, self.runner]:
            with self.subTest(path=selected.name):
                preserved = selected.with_name(selected.name + "-preserved")
                selected.rename(preserved)
                selected.symlink_to(preserved, target_is_directory=True)
                try:
                    with self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_cleanup_refused$"):
                        self.validate(AL_IAM_CACHE_OUTCOME="failure")
                finally:
                    selected.unlink()
                    preserved.rename(selected)
                self.assertTrue(self.partial.exists())

    def test_relative_root_and_traversal_paths_never_authorize_cleanup(self):
        for name in ["", "/", "relative-runner", str(self.runner / ".." / self.runner.name)]:
            with self.subTest(path=name), self.assertRaisesRegex(migration.MigrationRefused, "^cache_migration_cleanup_refused$"):
                self.validate(AL_IAM_CACHE_OUTCOME="failure", RUNNER_TEMP=name)
        self.assertTrue(self.partial.exists())

    def test_restore_cli_emits_safe_bounded_transport_json_on_success_and_refusal(self):
        for environment, expected in [(self.environment, 0),
                                      ({**self.environment, "AL_IAM_CACHE_MATCHED_KEY": ""}, 0),
                                      ({**self.environment, "AL_IAM_CACHE_MATCHED_KEY": migration.BASELINE_CACHE_KEY}, 0),
                                      ({**self.environment, "AL_IAM_CACHE_MATCHED_KEY": "PRIVATE-KEY"}, 1),
                                      ({**self.environment, "AL_IAM_CACHE_OUTCOME": "failure", "RUNNER_TEMP": "/PRIVATE-PATH"}, 1)]:
            with self.subTest(expected=expected):
                code, stdout, stderr = self.cli(["restore"], environment)
                self.assertEqual(code, expected)
                result = json.loads(stdout)
                self.assertEqual(result["contract"], migration.CONTRACT)
                self.assertEqual(result["status"], "checked" if expected == 0 else "failed")
                self.assertIs(result["inputVerificationRequired"], True)
                self.assertIs(result["actualBuildAccepted"], False)
                self.assertNotIn("PRIVATE", stdout + stderr)
                self.assertLess(len(stdout), 500)
                self.assertEqual(stderr, "" if expected == 0 else result["failure"]["category"] + "\n")

    def test_failed_restore_cli_reports_cleanup_as_transport_only_success(self):
        code, stdout, stderr = self.cli(["restore"], {**self.environment, "AL_IAM_CACHE_OUTCOME": "failure"})
        self.assertEqual((code, stderr), (0, ""))
        self.assertEqual(json.loads(stdout)["cacheDisposition"], "failed_restore_discarded")
        self.assertIs(json.loads(stdout)["inputVerificationRequired"], True)
        self.assertFalse(self.cache.exists())
        self.assertTrue(self.marker.exists())

    def test_bad_arguments_never_echo_caller_text(self):
        code, stdout, stderr = self.cli(["restore", "/PRIVATE-PATH"])
        self.assertEqual(code, 1)
        self.assertEqual(json.loads(stdout)["failure"]["category"], "cache_migration_arguments_refused")
        self.assertEqual(stderr, "cache_migration_arguments_refused\n")
        self.assertNotIn("PRIVATE", stdout + stderr)


if __name__ == "__main__":
    unittest.main()

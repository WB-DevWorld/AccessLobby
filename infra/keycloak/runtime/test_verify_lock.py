import hashlib
import json
from pathlib import Path
import shutil
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).parent))
from verify_lock import LockRefused, package_filename, verify_local


class RuntimeLockTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.directory = Path(self.temporary.name)
        for name in ("runtime-inputs.json", "packages.lock.json", "expected-packages.tsv", "runtime-packages.txt", "deb-files.sha256", "packages.Dockerfile"):
            shutil.copyfile(Path(__file__).parent / name, self.directory / name)

    def test_current_lock_is_internally_consistent(self):
        _, lock = verify_local(self.directory)
        self.assertEqual(len(lock["packages"]), 117)

    def test_matching_security_pair_and_signed_repository_scope(self):
        _, lock = verify_local(self.directory)
        versions = {p["name"]: p["version"] for p in lock["packages"]}
        self.assertEqual((versions["libc6"], versions["libc-bin"]), ("2.39-0ubuntu8.13",) * 2)
        runtime = self.directory / "runtime-inputs.json"
        data = json.loads(runtime.read_bytes())
        data["operatingSystem"]["repositories"].pop()
        runtime.write_text(json.dumps(data))
        with self.assertRaisesRegex(LockRefused, "repository_evidence_mismatch"):
            verify_local(self.directory)

    def test_package_metadata_change_cannot_reuse_previous_lock_hash(self):
        file = self.directory / "packages.lock.json"
        file.write_text(file.read_text().replace('"amd64"', '"arm64"', 1))
        with self.assertRaisesRegex(LockRefused, "lock_hash"):
            verify_local(self.directory)

    def test_docker_verified_context_drift_is_refused(self):
        file = self.directory / "packages.Dockerfile"
        file.write_text(file.read_text().replace("runtime-debs/", "unverified-debs/", 1))
        with self.assertRaisesRegex(LockRefused, "docker_inputs"):
            verify_local(self.directory)

    def test_missing_inventory_or_checksum_row_is_refused(self):
        for name in ("expected-packages.tsv", "deb-files.sha256"):
            with self.subTest(name=name):
                original = (self.directory / name).read_text()
                (self.directory / name).write_text("\n".join(original.splitlines()[1:]) + "\n")
                with self.assertRaises(LockRefused):
                    verify_local(self.directory)
                (self.directory / name).write_text(original)

    def test_package_path_cannot_escape_canonical_pool(self):
        package = {"debPath": "../outside.deb", "debSha256": "0" * 64, "debBytes": 1, "arch": "amd64"}
        with self.assertRaisesRegex(LockRefused, "path_invalid"):
            package_filename(package)
        for path in ("https://another.example/payload.deb", "/pool/main/outside.deb", "pool/main/../outside.deb"):
            package["debPath"] = path
            with self.assertRaises(LockRefused):
                package_filename(package)


if __name__ == "__main__":
    unittest.main()

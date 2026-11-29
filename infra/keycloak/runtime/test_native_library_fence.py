import os
from pathlib import Path
import subprocess
import tempfile
import unittest


class NativeLibraryFenceTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.root.chmod(0o755)
        self.script = Path(__file__).parent / "check-native-libraries.sh"

    def run_probe(self, *roots):
        options = {"user": 1000, "group": 0, "extra_groups": ()} if os.geteuid() == 0 else {}
        return subprocess.run(["bash", str(self.script), *map(str, roots)], capture_output=True, text=True, **options)

    def test_readable_tree_without_unselected_libraries_passes(self):
        (self.root / "libjava.so").write_text("inert fixture")
        self.assertEqual(self.run_probe(self.root).returncode, 0)

    def test_actual_forbidden_file_or_symlink_refuses(self):
        for name in ("libsqlite3.so.0", "libsoftokn3.so", "libnss3.so"):
            fixture = self.root / name
            fixture.symlink_to("libjava.so")
            result = self.run_probe(self.root)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stderr.strip(), "unselected_sqlite_or_mozilla_nss_library_present")
            fixture.unlink()

    def test_unreadable_subtree_cannot_claim_absence(self):
        hidden = self.root / "hidden"
        hidden.mkdir()
        (hidden / "libsqlite3.so.0").write_text("inert permission fixture")
        hidden.chmod(0)
        try:
            result = self.run_probe(self.root)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stderr.strip(), "runtime_library_inventory_unavailable")
            self.assertFalse(result.stdout)
        finally:
            hidden.chmod(0o755)

    def test_missing_root_refuses_instead_of_reporting_absence(self):
        result = self.run_probe(self.root / "absent")
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr.strip(), "runtime_library_inventory_unavailable")

    def test_explicit_usrmerge_alias_is_inspected(self):
        (self.root / "libnss3.so").write_text("inert fixture")
        alias = self.root / "alias"
        alias.symlink_to(self.root)
        result = self.run_probe(alias)
        self.assertEqual(result.returncode, 1)
        self.assertEqual(result.stderr.strip(), "unselected_sqlite_or_mozilla_nss_library_present")


if __name__ == "__main__":
    unittest.main()

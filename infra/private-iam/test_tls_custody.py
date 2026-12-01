"""Owned real-certificate checks for the renderer's protected TLS paths."""
import importlib.util
import os
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("tls_custody_render", Path(__file__).with_name("render.py"))
render = importlib.util.module_from_spec(spec)
spec.loader.exec_module(render)


class TlsCustodyTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="al-tls-custody-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.directory = self.root / "protected"
        self.directory.mkdir(mode=0o700)
        self.key = self.directory / "key.pem"
        self.cert = self.directory / "cert.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
                        "-keyout", str(self.key), "-out", str(self.cert), "-subj", "/CN=iam.example.test",
                        "-addext", "subjectAltName=DNS:iam.example.test"], check=True,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.key.chmod(0o600)

    def validate(self, directory=None):
        directory = directory or self.directory
        return render.validate_tls(str(directory / self.cert.name), str(directory / self.key.name),
                                   str(directory / self.cert.name), "iam.example.test")

    def test_actual_private_pair_beneath_private_owner_and_root_sticky_tmp_passes(self):
        cert, key, uid, gid = self.validate()
        self.assertEqual((cert, key), (str(self.cert), str(self.key)))
        self.assertEqual((uid, gid), (os.geteuid(), os.getegid()))
        self.directory.chmod(0o755)  # Existing native fixture's traversable TLS directory.
        self.validate()
        if os.geteuid() == 0:
            self.directory.chmod(0o1777)
            self.validate()
            self.directory.chmod(0o700)

    def test_group_or_world_writable_parent_refused_before_tls_commands(self):
        modes = [0o770, 0o777] + ([0o1777] if os.geteuid() != 0 else [])
        for mode in modes:
            with self.subTest(mode=oct(mode)):
                self.directory.chmod(mode)
                with patch.object(render, "run_checked", wraps=render.run_checked) as command:
                    with self.assertRaisesRegex(render.Refusal, "^protected_tls_parent_required$"):
                        self.validate()
                    command.assert_not_called()
        self.directory.chmod(0o700)
        self.validate()

    def test_ancestor_symlink_and_dotdot_path_are_not_protected_tls_paths(self):
        alias = self.root / "alias"
        alias.symlink_to(self.directory, target_is_directory=True)
        for directory in [alias, self.directory / ".." / "protected"]:
            with self.subTest(directory=directory.name), self.assertRaises(render.Refusal):
                self.validate(directory)


if __name__ == "__main__":
    unittest.main()

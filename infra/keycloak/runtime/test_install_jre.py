import hashlib
import io
import json
from pathlib import Path
import sys
import tarfile
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).parent))
from install_jre import InputRefused, install


class JreInputTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)
        self.addCleanup(self.temporary.cleanup)

    def bundle(self, extra=(), *, version="21.0.13.1", budget=10000):
        archive = self.root / "input.tar.gz"
        contents = [
            ("jre/release", ('JAVA_VERSION="' + version + '"\nJAVA_RUNTIME_VERSION="21.0.13.1+2-LTS"\nOS_ARCH="x86_64"\nOS_NAME="Linux"\n').encode()),
            ("jre/bin/java", b"fixture executable"),
            ("jre/lib/server/libjvm.so", b"fixture library"),
            ("jre/lib/security/cacerts", b"public fixture trust store"),
        ]
        with tarfile.open(archive, "w:gz") as target:
            for name, content in contents:
                info = tarfile.TarInfo(name)
                info.size = len(content)
                info.mode = 0o755 if name.endswith("/java") else 0o644
                target.addfile(info, io.BytesIO(content))
            for info, content in extra:
                target.addfile(info, io.BytesIO(content) if content is not None else None)
        specification = {"bytes": archive.stat().st_size, "sha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
                         "rootDirectory": "jre", "maxMembers": 100, "maxUnpackedBytes": budget,
                         "javaVersion": "21.0.13.1", "javaRuntimeVersion": "21.0.13.1+2-LTS"}
        return archive, specification

    def test_valid_input_is_installed_once_without_replacing_existing_tree(self):
        archive, spec = self.bundle()
        output = self.root / "installed"
        self.assertTrue(install(archive, output, spec)["verified"])
        self.assertEqual((output / "bin/java").stat().st_mode & 0o777, 0o755)
        with self.assertRaisesRegex(InputRefused, "destination_already_exists"):
            install(archive, output, spec)

    def test_content_change_is_refused_before_unpacking(self):
        archive, spec = self.bundle()
        content = bytearray(archive.read_bytes())
        content[-1] ^= 1
        archive.write_bytes(content)
        with self.assertRaisesRegex(InputRefused, "checksum"):
            install(archive, self.root / "out", spec)
        self.assertFalse((self.root / "out").exists())

    def test_archive_symlink_and_size_mismatch_are_refused(self):
        archive, spec = self.bundle()
        linked = self.root / "linked"
        linked.symlink_to(archive)
        with self.assertRaisesRegex(InputRefused, "type_or_size"):
            install(linked, self.root / "out", spec)
        spec["bytes"] += 1
        with self.assertRaisesRegex(InputRefused, "type_or_size"):
            install(archive, self.root / "out", spec)

    def test_traversal_cannot_write_outside_destination(self):
        info = tarfile.TarInfo("jre/../../escaped")
        info.size = 1
        archive, spec = self.bundle([(info, b"x")])
        with self.assertRaisesRegex(InputRefused, "outside_root"):
            install(archive, self.root / "out", spec)
        self.assertFalse((self.root / "escaped").exists())

    def test_outside_symlink_is_refused(self):
        info = tarfile.TarInfo("jre/lib/escape")
        info.type = tarfile.SYMTYPE
        info.linkname = "../../outside"
        archive, spec = self.bundle([(info, None)])
        with self.assertRaisesRegex(InputRefused, "link_outside_root"):
            install(archive, self.root / "out", spec)

    def test_link_cannot_redirect_later_file(self):
        link = tarfile.TarInfo("jre/alias")
        link.type = tarfile.SYMTYPE
        link.linkname = "lib"
        file = tarfile.TarInfo("jre/alias/write")
        file.size = 1
        archive, spec = self.bundle([(link, None), (file, b"x")])
        with self.assertRaisesRegex(InputRefused, "link_collision"):
            install(archive, self.root / "out", spec)

    def test_hardlink_outside_root_and_special_files_are_refused(self):
        for kind, target in [(tarfile.LNKTYPE, "../outside"), (tarfile.FIFOTYPE, "")]:
            with self.subTest(kind=kind):
                info = tarfile.TarInfo("jre/special")
                info.type, info.linkname = kind, target
                archive, spec = self.bundle([(info, None)])
                with self.assertRaises(InputRefused):
                    install(archive, self.root / "out", spec)

    def test_duplicate_file_and_unpacked_budget_are_refused(self):
        info = tarfile.TarInfo("jre/bin/java")
        info.size = 1
        archive, spec = self.bundle([(info, b"x")])
        with self.assertRaisesRegex(InputRefused, "duplicate"):
            install(archive, self.root / "out", spec)
        archive, spec = self.bundle(budget=1)
        with self.assertRaisesRegex(InputRefused, "budget"):
            install(archive, self.root / "out", spec)

    def test_wrong_java_release_cannot_become_installed(self):
        archive, spec = self.bundle(version="21.0.13")
        with self.assertRaisesRegex(InputRefused, "release_version"):
            install(archive, self.root / "out", spec)
        self.assertFalse((self.root / "out").exists())


if __name__ == "__main__":
    unittest.main()

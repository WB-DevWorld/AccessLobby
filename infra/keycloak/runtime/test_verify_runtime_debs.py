import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest


class RuntimeDebDirectoryTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.debs = self.root / 'debs'
        self.debs.mkdir()
        self.checksums = self.root / 'checksums'
        rows = []
        for index in range(117):
            name = f'package-{index:03}.deb'
            body = f'owned public test bytes {index}'.encode()
            (self.debs / name).write_bytes(body)
            rows.append(hashlib.sha256(body).hexdigest() + '  ' + name + '\n')
        self.checksums.write_text(''.join(rows))

    def verify(self):
        return subprocess.run(['bash', str(Path(__file__).with_name('verify-runtime-debs.sh')),
                               str(self.checksums), str(self.debs)],
                              capture_output=True, timeout=5).returncode

    def test_exact_regular_locked_files_pass(self):
        self.assertEqual(self.verify(), 0)

    def test_changed_bytes_fail(self):
        (self.debs / 'package-010.deb').write_bytes(b'changed')
        self.assertNotEqual(self.verify(), 0)

    def test_extra_package_fails_before_installation(self):
        (self.debs / 'unverified.deb').write_bytes(b'extra')
        self.assertNotEqual(self.verify(), 0)

    def test_link_plus_unchecked_regular_package_cannot_preserve_file_count(self):
        target = self.debs / 'package-010.deb'
        outside = self.root / 'outside.deb'
        outside.write_bytes(target.read_bytes())
        target.unlink()
        target.symlink_to(outside)
        (self.debs / 'unverified.deb').write_bytes(b'extra')
        self.assertNotEqual(self.verify(), 0)

    def test_expected_link_alone_fails_even_with_matching_bytes(self):
        target = self.debs / 'package-010.deb'
        outside = self.root / 'outside.deb'
        outside.write_bytes(target.read_bytes())
        target.unlink()
        target.symlink_to(outside)
        self.assertNotEqual(self.verify(), 0)

    def test_hidden_or_nested_extra_entry_fails(self):
        for extra in ('.hidden', 'nested'):
            with self.subTest(extra=extra):
                path = self.debs / extra
                path.mkdir()
                self.assertNotEqual(self.verify(), 0)
                path.rmdir()

    def test_duplicate_manifest_row_cannot_omit_an_unchecked_package(self):
        rows = self.checksums.read_text().splitlines(keepends=True)
        rows[10] = rows[0]
        self.checksums.write_text(''.join(rows))
        (self.debs / 'package-010.deb').write_bytes(b'unchecked modified package')
        self.assertNotEqual(self.verify(), 0)

    def test_malformed_manifest_never_reads_or_echoes_external_paths(self):
        for name in ['../PRIVATE-PATH.deb', '/PRIVATE-PATH.deb', 'package-000.deb PRIVATE']:
            with self.subTest(name=name):
                rows = self.checksums.read_text().splitlines(keepends=True)
                rows[0] = '0' * 64 + '  ' + name + '\n'
                self.checksums.write_text(''.join(rows))
                result = subprocess.run(['bash', str(Path(__file__).with_name('verify-runtime-debs.sh')),
                                         str(self.checksums), str(self.debs)], capture_output=True, text=True, timeout=5)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stderr.strip(), 'runtime_deb_manifest_invalid')
                self.assertFalse(result.stdout)

    def test_hash_failure_keeps_bounded_safe_diagnostic(self):
        (self.debs / 'package-010.deb').write_bytes(b'changed')
        result = subprocess.run(['bash', str(Path(__file__).with_name('verify-runtime-debs.sh')),
                                 str(self.checksums), str(self.debs)], capture_output=True, text=True, timeout=5)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(result.stderr.strip(), 'runtime_deb_hash_mismatch')
        self.assertFalse(result.stdout)


if __name__ == '__main__':
    unittest.main()

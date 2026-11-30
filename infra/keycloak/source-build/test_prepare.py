"""Security boundaries of the owned-source preparation step."""

import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch


SPEC = importlib.util.spec_from_file_location("prepare", Path(__file__).with_name("prepare.py"))
prepare = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(prepare)

BASELINE = b'''<project xmlns="http://maven.apache.org/POM/4.0.0">
    <properties><quarkus.version>3.40.1.1</quarkus.version><quarkus.build.version>3.40.1.1</quarkus.build.version></properties>
    <dependencyManagement>

        <dependencies>
        </dependencies>
    </dependencyManagement>
</project>
'''
EXTENSIONS = b'''<extensions>
    <extension>
        <groupId>org.apache.maven.extensions</groupId>
        <artifactId>maven-build-cache-extension</artifactId>
        <version>1.2.0</version>
    </extension>
</extensions>
'''


class PreparationBoundaryTests(unittest.TestCase):
    def pins(self, original=BASELINE):
        return {"source": {"rootPomSha256": hashlib.sha256(original).hexdigest()}, "quarkusVersion": "3.40.1.1"}

    def test_pins_separate_runtime_and_managed_test_dependencies(self):
        pins = json.loads(prepare.MANIFEST.read_text())
        self.assertEqual([d["coordinate"] for d in pins["runtimeDependencies"]], ["com.google.guava:guava:33.7.2-jre"])
        self.assertEqual(pins["runtimeDependencies"][0]["scope"], "compile")
        self.assertEqual([d["coordinate"] for d in pins["managedTestDependencies"]], ["com.google.guava:failureaccess:1.0.3"])
        self.assertEqual(pins["managedTestDependencies"][0]["scope"], "test")
        self.assertEqual(pins["managedTestDependencies"][0]["module"], "quarkus/deployment")
        self.assertIs(pins["managedTestDependencies"][0]["mustNotBePackaged"], True)
        self.assertEqual(pins["source"]["runtimePomSha256"], "bbeb439ab0ff1e6620e77149e6fa69226677b8950e678cb9c7f16ae1eeb3c934")

    def test_source_drift_refuses_before_patching(self):
        with self.assertRaisesRegex(ValueError, "upstream_pom_hash_mismatch"):
            prepare.patch_pom(BASELINE + b" ", self.pins())

    def test_platform_version_drift_refuses(self):
        changed = BASELINE.replace(b"3.40.1.1", b"4.0.1")
        with self.assertRaisesRegex(ValueError, "quarkus_platform_changed"):
            prepare.patch_pom(changed, self.pins(changed))

    def test_minimal_patch_preserves_platform_and_exclusions(self):
        patched = prepare.patch_pom(BASELINE, self.pins())
        self.assertIn(b"<version>33.7.2-jre</version>", patched)
        self.assertIn(b"<version>1.0.3</version>", patched)
        self.assertIn(b"<artifactId>jsr305</artifactId>", patched)
        self.assertIn(b"<artifactId>listenablefuture</artifactId>", patched)
        self.assertEqual(patched.replace(prepare.OVERRIDE.encode(), b""), BASELINE)

    def test_cold_build_omits_only_reviewed_optional_cache_loader(self):
        pins = {"coldBuild": {"upstreamExtensionsSha256": hashlib.sha256(EXTENSIONS).hexdigest()}}
        result = prepare.cold_build_extensions(EXTENSIONS, pins)
        self.assertNotIn(b"<extension>", result)
        self.assertIn(b"tests/checks unchanged", result)

    def test_cold_build_refuses_any_different_extension(self):
        changed = EXTENSIONS.replace(b"maven-build-cache-extension", b"required-security-extension")
        pins = {"coldBuild": {"upstreamExtensionsSha256": hashlib.sha256(changed).hexdigest()}}
        with self.assertRaisesRegex(ValueError, "unexpected_upstream_extensions"):
            prepare.cold_build_extensions(changed, pins)

    def test_cold_build_refuses_upstream_loader_drift(self):
        pins = {"coldBuild": {"upstreamExtensionsSha256": "0" * 64}}
        with self.assertRaisesRegex(ValueError, "upstream_extensions_hash_mismatch"):
            prepare.cold_build_extensions(EXTENSIONS, pins)

    def test_vendor_source_cannot_be_prepared_inside_repository(self):
        with self.assertRaisesRegex(ValueError, "vendor_source_must_remain_outside_repository"):
            prepare.require_outside_repo(prepare.ROOT / "vendor")

    def test_bad_cache_is_preserved_and_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            target = cache / "source.tar.gz"
            target.write_bytes(b"tampered")
            with self.assertRaisesRegex(ValueError, "cached_artifact_hash_mismatch"):
                prepare.fetch_verified({"filename": target.name, "sha256": "0" * 64}, cache)
            self.assertEqual(target.read_bytes(), b"tampered")

    def test_cached_archive_links_and_fifo_are_preserved_and_refused_without_reading(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            body = b"owned archive fixture"
            outside = cache / "outside"
            outside.write_bytes(body)
            target = cache / "archive"
            pin = {"filename": target.name, "sha256": hashlib.sha256(body).hexdigest()}
            for kind in ['link', 'dangling_link', 'fifo']:
                with self.subTest(kind=kind):
                    if kind == 'fifo':
                        os.mkfifo(target)
                    else:
                        target.symlink_to(outside if kind == 'link' else cache / 'absent')
                    with patch.object(prepare.urllib.request, "urlopen") as fetch:
                        with self.assertRaisesRegex(ValueError, '^artifact_file_refused$'):
                            prepare.fetch_verified(pin, cache)
                        fetch.assert_not_called()
                    self.assertTrue(target.exists() or target.is_symlink())
                    target.unlink()

    def test_archive_read_budget_applies_to_download_and_restored_files(self):
        body = b'archive exceeds fixture budget'
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            pin = {'filename': 'archive', 'sha256': hashlib.sha256(body).hexdigest(),
                   'url': 'https://example.invalid/source'}
            with patch.object(prepare, 'MAX_ARCHIVE_BYTES', len(body) - 1), \
                 patch.object(prepare.urllib.request, 'urlopen', return_value=io.BytesIO(body)):
                with self.assertRaisesRegex(ValueError, '^artifact_size_refused$'):
                    prepare.fetch_verified(pin, cache)
                self.assertFalse(list(cache.iterdir()))
                target = cache / pin['filename']
                target.write_bytes(body)
                with self.assertRaisesRegex(ValueError, '^artifact_size_refused$'):
                    prepare.fetch_verified(pin, cache)
                self.assertEqual(target.read_bytes(), body)

    def test_archive_download_does_not_overwrite_an_entry_created_during_fetch(self):
        body = b'owned valid archive fixture'
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            target = cache / 'archive'
            pin = {'filename': target.name, 'sha256': hashlib.sha256(body).hexdigest(),
                   'url': 'https://example.invalid/source'}
            def concurrent(*args, **kwargs):
                target.write_bytes(b'preserve unrelated entry')
                return io.BytesIO(body)
            with patch.object(prepare.urllib.request, 'urlopen', side_effect=concurrent):
                with self.assertRaisesRegex(ValueError, '^cached_artifact_hash_mismatch$'):
                    prepare.fetch_verified(pin, cache)
            self.assertEqual(target.read_bytes(), b'preserve unrelated entry')
            self.assertEqual(list(cache.iterdir()), [target])

    def test_unrelated_partial_is_never_deleted_or_reused(self):
        body = b'owned valid archive fixture'
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            unrelated = cache / 'archive.partial'
            unrelated.write_bytes(b'preserve partial')
            pin = {'filename': 'archive', 'sha256': hashlib.sha256(body).hexdigest(),
                   'url': 'https://example.invalid/source'}
            with patch.object(prepare.urllib.request, 'urlopen', return_value=io.BytesIO(body)):
                self.assertEqual(prepare.fetch_verified(pin, cache).read_bytes(), body)
            self.assertEqual(unrelated.read_bytes(), b'preserve partial')
            self.assertEqual({path.name for path in cache.iterdir()}, {'archive', 'archive.partial'})

    def test_download_requires_https(self):
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "https_source_required"):
                prepare.fetch_verified({"filename": "source", "sha256": "0" * 64, "url": "http://example.invalid/source"}, Path(directory))

    def test_wrong_download_hash_never_installs_source(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory)
            with patch.object(prepare.urllib.request, "urlopen", return_value=io.BytesIO(b"wrong")):
                with self.assertRaisesRegex(ValueError, "downloaded_artifact_hash_mismatch"):
                    prepare.fetch_verified({"filename": "source", "sha256": "0" * 64, "url": "https://example.invalid/source"}, cache)
            self.assertFalse(list(cache.iterdir()))

    def test_source_bundle_freezes_all_bytes_with_stable_metadata(self):
        with tempfile.TemporaryDirectory() as directory:
            base = Path(directory)
            source = base / "source"
            source.mkdir()
            (source / "pom.xml").write_bytes(b"frozen source")
            first = prepare.source_bundle(source, base / "first.tar.gz")
            import os
            os.utime(source / "pom.xml", (100, 100))
            second = prepare.source_bundle(source, base / "second.tar.gz")
            self.assertEqual(first, second)
            (source / "pom.xml").write_bytes(b"changed source")
            self.assertNotEqual(first, prepare.source_bundle(source, base / "third.tar.gz"))

    def test_traversal_archive_is_refused_without_output(self):
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "cache"
            cache.mkdir()
            archive = cache / "source.tar.gz"
            with tarfile.open(archive, "w:gz") as output:
                member = tarfile.TarInfo("keycloak/../../outside")
                member.size = 1
                output.addfile(member, io.BytesIO(b"x"))
            pins = {"source": {"filename": archive.name, "sha256": prepare.digest(archive), "directory": "keycloak"}}
            destination = Path(directory) / "prepared"
            with self.assertRaises((tarfile.FilterError, ValueError)):
                prepare.prepare(destination, cache, pins)
            self.assertFalse(destination.exists())


if __name__ == "__main__":
    unittest.main()

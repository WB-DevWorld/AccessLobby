import hashlib
import importlib.util
import io
from pathlib import Path
import tempfile
import tarfile
import unittest
import warnings
import zipfile


SPEC = importlib.util.spec_from_file_location("verify_distribution", Path(__file__).with_name("verify_distribution.py"))
verify = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify)


def jar(version):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as result:
        result.writestr("META-INF/maven/com.google.guava/guava/pom.properties", "version=" + version)
    return output.getvalue()


class DistributionBoundaryTests(unittest.TestCase):
    def run_inspection(self, entries, expected, license=True, archive_format="zip", directories=False):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / ("distribution." + archive_format)
            pairs = list(entries.items() if isinstance(entries, dict) else entries)
            members = [("keycloak/lib/lib/main/" + name, content) for name, content in pairs]
            if license:
                members.append(("keycloak/LICENSE.txt", b"license fixture"))
            if archive_format == "zip":
                with zipfile.ZipFile(source, "w") as output:
                    if directories:
                        output.writestr("keycloak/", b"")
                        output.writestr("keycloak/lib/", b"")
                    with warnings.catch_warnings():
                        warnings.filterwarnings("ignore", message="Duplicate name:", category=UserWarning)
                        for name, content in members:
                            output.writestr(name, content)
            else:
                with tarfile.open(source, "w:gz" if archive_format == "tar.gz" else "w") as output:
                    if directories:
                        for name in ["keycloak/", "keycloak/lib/"]:
                            item = tarfile.TarInfo(name)
                            item.type = tarfile.DIRTYPE
                            output.addfile(item)
                    for name, content in members:
                        item = tarfile.TarInfo(name)
                        item.size = len(content)
                        output.addfile(item, io.BytesIO(content))
            pins = {"source": {"licenseSha256": hashlib.sha256(b"license fixture").hexdigest()}, "runtimeDependencies": [{
                "coordinate": "com.google.guava:guava:33.7.2-jre",
                "sha256": hashlib.sha256(expected).hexdigest(),
            }]}
            return verify.inspect(source, pins)

    def test_actual_bytes_and_metadata_required(self):
        good = jar("33.7.2-jre")
        result = self.run_inspection({"guava.jar": good}, good)
        self.assertEqual(result["dependencies"][0]["coordinate"], "com.google.guava:guava:33.7.2-jre")
        self.assertFalse(result["fullVulnerabilityScanAccepted"])
        self.assertFalse(result["upgradeOrRuntimeAccepted"])

    def test_renamed_old_artifact_is_refused(self):
        with self.assertRaisesRegex(ValueError, "packaged_dependency_mismatch"):
            self.run_inspection({"guava-33.7.2-jre.jar": jar("33.6.0-jre")}, jar("33.7.2-jre"))

    def test_mutated_artifact_is_refused(self):
        good = jar("33.7.2-jre")
        with self.assertRaisesRegex(ValueError, "packaged_dependency_mismatch"):
            self.run_inspection({"guava.jar": good + b"changed"}, good)

    def test_duplicate_artifact_is_refused(self):
        good = jar("33.7.2-jre")
        with self.assertRaisesRegex(ValueError, "exactly_one_packaged_dependency_required"):
            self.run_inspection({"one.jar": good, "two.jar": good}, good)

    def test_duplicate_same_path_old_then_new_is_refused_before_inventory(self):
        old, good = jar("33.6.0-jre"), jar("33.7.2-jre")
        for archive_format in ["zip", "tar", "tar.gz"]:
            with self.subTest(archive_format=archive_format):
                with self.assertRaisesRegex(ValueError, "duplicate_archive_member_path"):
                    self.run_inspection([("guava.jar", old), ("guava.jar", good)], good, archive_format=archive_format)

    def test_duplicate_same_path_identical_bytes_is_refused(self):
        good = jar("33.7.2-jre")
        for archive_format in ["zip", "tar", "tar.gz"]:
            with self.subTest(archive_format=archive_format):
                with self.assertRaisesRegex(ValueError, "duplicate_archive_member_path"):
                    self.run_inspection([("guava.jar", good), ("guava.jar", good)], good, archive_format=archive_format)

    def test_unique_explicit_directory_entries_remain_valid(self):
        good = jar("33.7.2-jre")
        for archive_format in ["zip", "tar", "tar.gz"]:
            with self.subTest(archive_format=archive_format):
                result = self.run_inspection({"guava.jar": good}, good, archive_format=archive_format, directories=True)
                self.assertEqual(result["runtimeJarCount"], 1)

    def test_missing_license_is_refused(self):
        good = jar("33.7.2-jre")
        with self.assertRaisesRegex(ValueError, "exact_upstream_license_required"):
            self.run_inspection({"guava.jar": good}, good, license=False)


if __name__ == "__main__":
    unittest.main()

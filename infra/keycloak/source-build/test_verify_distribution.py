import hashlib
import importlib.util
import io
from pathlib import Path
import stat
import tempfile
import tarfile
import unittest
import warnings
import zipfile


SPEC = importlib.util.spec_from_file_location("verify_distribution", Path(__file__).with_name("verify_distribution.py"))
verify = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(verify)


def jar(version, artifact="guava", classes=()):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w") as result:
        if version is not None:
            result.writestr("META-INF/maven/com.google.guava/" + artifact + "/pom.properties", "version=" + version)
        for name in classes:
            result.writestr(name, b"class fixture")
    return output.getvalue()


class DistributionBoundaryTests(unittest.TestCase):
    def run_inspection(self, entries, expected, license=True, archive_format="zip", directories=False, extra_members=(), runtime_scope="compile"):
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / ("distribution." + archive_format)
            pairs = list(entries.items() if isinstance(entries, dict) else entries)
            members = [("keycloak/lib/lib/main/" + name, content) for name, content in pairs]
            members.extend(extra_members)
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
                        item = name if isinstance(name, tarfile.TarInfo) else tarfile.TarInfo(name)
                        item.size = len(content)
                        output.addfile(item, io.BytesIO(content))
            pins = {"source": {"licenseSha256": hashlib.sha256(b"license fixture").hexdigest()}, "runtimeDependencies": [{
                "coordinate": "com.google.guava:guava:33.7.2-jre",
                "scope": runtime_scope,
                "sha256": hashlib.sha256(expected).hexdigest(),
            }], "managedTestDependencies": [{
                "coordinate": "com.google.guava:failureaccess:1.0.3",
                "scope": "test",
                "module": "quarkus/deployment",
                "mustNotBePackaged": True,
            }]}
            return verify.inspect(source, pins)

    def test_actual_bytes_and_metadata_required(self):
        good = jar("33.7.2-jre")
        result = self.run_inspection({"guava.jar": good}, good)
        self.assertEqual(result["dependencies"][0]["coordinate"], "com.google.guava:guava:33.7.2-jre")
        self.assertFalse(result["fullVulnerabilityScanAccepted"])
        self.assertFalse(result["upgradeOrRuntimeAccepted"])
        self.assertEqual(result["packagedFailureaccessCount"], 0)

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

    def test_duplicate_guava_outside_lib_is_refused(self):
        good = jar("33.7.2-jre")
        with self.assertRaisesRegex(ValueError, "exactly_one_packaged_dependency_required"):
            self.run_inspection(
                {"guava.jar": good}, good,
                extra_members=[("keycloak/providers/another-guava.jar", good)],
            )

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

    def test_missing_guava_is_refused(self):
        with self.assertRaisesRegex(ValueError, "exactly_one_packaged_dependency_required"):
            self.run_inspection({}, jar("33.7.2-jre"))

    def test_wrong_runtime_scope_manifest_is_refused(self):
        with self.assertRaisesRegex(ValueError, "exact_runtime_guava_role_required"):
            self.run_inspection({"guava.jar": jar("33.7.2-jre")}, jar("33.7.2-jre"), runtime_scope="test")

    def test_packaged_test_helper_metadata_is_refused(self):
        good = jar("33.7.2-jre")
        for archive_format in ["zip", "tar", "tar.gz"]:
            for helper_version in ["1.0.1", "1.0.3"]:
                with self.subTest(archive_format=archive_format, helper_version=helper_version):
                    with self.assertRaisesRegex(ValueError, "test_only_dependency_packaged"):
                        self.run_inspection(
                            {"guava.jar": good, "renamed-helper.jar": jar(helper_version, "failureaccess")},
                            good, archive_format=archive_format,
                        )

    def test_packaged_test_helper_class_without_metadata_is_refused(self):
        good = jar("33.7.2-jre")
        for class_name in [
            "com/google/common/util/concurrent/internal/InternalFutureFailureAccess.class",
            "com/google/common/util/concurrent/internal/InternalFutures.class",
        ]:
            for archive_format in ["zip", "tar", "tar.gz"]:
                with self.subTest(class_name=class_name, archive_format=archive_format):
                    with self.assertRaisesRegex(ValueError, "test_only_dependency_packaged"):
                        self.run_inspection(
                            {"guava.jar": good}, good, archive_format=archive_format,
                            extra_members=[("keycloak/providers/renamed.jar", jar(None, classes=[class_name]))],
                        )

    def test_tar_links_cannot_hide_a_runtime_jar_under_a_non_jar_payload(self):
        good = jar("33.7.2-jre")
        hidden = jar(None, classes=["com/google/common/util/concurrent/internal/InternalFutureFailureAccess.class"])
        for archive_format in ["tar", "tar.gz"]:
            for kind, target in [(tarfile.LNKTYPE, "keycloak/data/helper.payload"),
                                 (tarfile.SYMTYPE, "../data/helper.payload")]:
                with self.subTest(archive_format=archive_format, kind=kind):
                    link = tarfile.TarInfo("keycloak/providers/hidden.jar")
                    link.type, link.linkname = kind, target
                    with self.assertRaisesRegex(ValueError, "archive_member_type_refused"):
                        self.run_inspection({"guava.jar": good}, good, archive_format=archive_format,
                                            extra_members=[("keycloak/data/helper.payload", hidden), (link, b"")])

    def test_special_tar_and_zip_members_cannot_receive_complete_inventory_proof(self):
        good = jar("33.7.2-jre")
        for archive_format in ["tar", "tar.gz", "zip"]:
            with self.subTest(archive_format=archive_format):
                if archive_format == "zip":
                    member = zipfile.ZipInfo("keycloak/providers/alias")
                    member.create_system = 3
                    member.external_attr = (stat.S_IFLNK | 0o777) << 16
                else:
                    member = tarfile.TarInfo("keycloak/providers/alias")
                    member.type = tarfile.FIFOTYPE
                with self.assertRaisesRegex(ValueError, "archive_member_type_refused"):
                    self.run_inspection({"guava.jar": good}, good, archive_format=archive_format,
                                        extra_members=[(member, b"")])

    def test_missing_license_is_refused(self):
        good = jar("33.7.2-jre")
        with self.assertRaisesRegex(ValueError, "exact_upstream_license_required"):
            self.run_inspection({"guava.jar": good}, good, license=False)


if __name__ == "__main__":
    unittest.main()

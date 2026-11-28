"""Synthetic metadata/real O_PATH tests, not native Docker or host acceptance."""
import copy
from contextlib import ExitStack
import errno
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch


DIRECTORY = Path(__file__).parent
SPEC = importlib.util.spec_from_file_location("manager_metadata_diagnostic", DIRECTORY / "diagnose_manager_source.py")
diagnostic = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(diagnostic)
CID = "ab" * 32
STORAGE = "/run/manager/acme.json"


def stat_record():
    return ("4321 (synthetic manager) S " + "0 " * 18 + "987654321 0 0\n").encode()


class MetadataFixture:
    """Fake daemon/proc metadata; actual source descriptors remain O_PATH."""
    def __init__(self, case="directory"):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name)
        self.storage = STORAGE if case != "nested" else "/run/manager/nested/acme.json"
        self.leaf = self.root / self.storage.lstrip("/")
        self.leaf.parent.mkdir(parents=True, mode=0o700)
        self.leaf.write_bytes(b"SYNTHETIC-STORE-NEVER-READ")
        self.leaf.chmod(0o600)
        self.bind = self.storage if case == "file" else str(Path(self.storage).parent)
        self.metadata = {"Id": CID, "Image": "sha256:" + "cd" * 32, "RestartCount": 0,
            "State": {"Running": True, "Pid": 4321, "StartedAt": "2026-11-28T12:00:00Z"},
            "Mounts": [{"Type": "bind", "Source": "/SENSITIVE-HOST-SOURCE", "Destination": self.bind,
                        "RW": True, "Propagation": "rprivate"}]}
        if case == "nested":
            self.metadata["Mounts"].insert(0, {**self.metadata["Mounts"][0], "Destination": "/run/manager"})
        device = self.leaf.stat().st_dev
        self.device = f"{os.major(device)}:{os.minor(device)}"
        self.mountinfo = (f"1 1 {self.device} / / rw - overlay overlay rw\n"
                          f"100 1 {self.device} /SENSITIVE-MOUNT-ROOT {self.bind} rw - ext4 /SENSITIVE-DEVICE rw\n").encode()
        self.inspections = [copy.deepcopy(self.metadata), copy.deepcopy(self.metadata)]
        self.mount_snapshots = [self.mountinfo, self.mountinfo]
        self.namespaces = ["mnt:[123456]", "mnt:[123456]"]
        self.bind_mount_id = self.leaf_mount_id = 100
        self.unsafe_leaf = {}
        self.reopened_bind_changed = self.reopened_leaf_changed = self.reopened_metadata_changed = False
        self.opened_leaf_count = self.opened_bind_count = 0
        self.source_flags = []
        self.opened = set()

    def close(self):
        self.temp.cleanup()

    def run(self):
        real_open, real_fstat, real_readlink = os.open, os.fstat, os.readlink
        real_root = real_open(self.root, os.O_PATH | os.O_DIRECTORY)
        proc_fd = [None]

        def opened(name, flags, *args, **kwargs):
            if name == "/proc/4321":
                fd = os.dup(real_root)
                proc_fd[0] = fd
            elif name == "root" and kwargs.get("dir_fd") == proc_fd[0]:
                fd = os.dup(real_root)
            else:
                if isinstance(name, str) and name.startswith("/"):
                    raise AssertionError("Never open a host Source or arbitrary absolute pathname")
                fd = real_open(name, flags, *args, **kwargs)
            self.opened.add(fd)
            location = real_readlink("/proc/self/fd/" + str(fd))
            if location == str(self.leaf):
                self.opened_leaf_count += 1
                self.source_flags.append(flags)
            if location == str(self.root / self.bind.lstrip("/")):
                self.opened_bind_count += 1
            return fd

        def info(fd):
            original = real_fstat(fd)
            values = {name: getattr(original, name) for name in ("st_dev", "st_ino", "st_size", "st_mode", "st_uid", "st_gid", "st_nlink", "st_mtime_ns", "st_ctime_ns")}
            values["st_uid"] = 0  # Synthetic ownership, never chmod/chown the host.
            location = real_readlink("/proc/self/fd/" + str(fd))
            if location == str(self.leaf):
                values.update(self.unsafe_leaf)
                if self.opened_leaf_count > 1:
                    if self.reopened_leaf_changed:
                        values["st_ino"] += 1
                    if self.reopened_metadata_changed:
                        values["st_mtime_ns"] += 1
            if location == str(self.root / self.bind.lstrip("/")) and self.opened_bind_count > 1 and self.reopened_bind_changed:
                values["st_ino"] += 1
            return SimpleNamespace(**values)

        def mount_id(fd):
            location = real_readlink("/proc/self/fd/" + str(fd))
            if location == str(self.leaf):
                return self.leaf_mount_id
            if location == str(self.root / self.bind.lstrip("/")):
                return self.bind_mount_id
            return 1

        def proc(_fd, name, _limit):
            if name == "stat":
                return stat_record()
            if name == "cgroup":
                return ("0::/docker/" + CID + "\n").encode()
            if name == "mountinfo":
                return self.mount_snapshots.pop(0)
            raise AssertionError("Only whitelisted proc metadata may be read")

        poll = Mock()
        poll.poll.return_value = []
        try:
            with ExitStack() as stack:
                for target, name, options in [
                    (diagnostic.os, "geteuid", {"return_value": 0}),
                    (diagnostic.os, "open", {"side_effect": opened}),
                    (diagnostic.os, "fstat", {"side_effect": info}),
                    (diagnostic.os, "readlink", {"side_effect": lambda path, **kwargs: "mnt:[999999]" if path == "/proc/self/ns/mnt" else real_readlink(path, **kwargs)}),
                    (diagnostic.os, "pidfd_open", {"side_effect": lambda *_: os.dup(real_root)}),
                    (diagnostic.os, "read", {"side_effect": AssertionError("No source or other bytes may be read by this fixture")}),
                    (diagnostic.manager, "_inspect", {"side_effect": self.inspections}),
                    (diagnostic.manager, "_namespace", {"side_effect": self.namespaces}),
                    (diagnostic.manager, "_read_proc", {"side_effect": proc}),
                    (diagnostic.manager, "_mount_id", {"side_effect": mount_id}),
                    (diagnostic.manager, "ManagerSource", {"side_effect": AssertionError("The content reader must not be constructed")}),
                    (diagnostic.select, "poll", {"return_value": poll}),
                ]:
                    stack.enter_context(patch.object(target, name, **options))
                stack.enter_context(patch("builtins.open", side_effect=AssertionError("No Python stream may read source content")))
                return diagnostic.diagnose(CID, self.storage)
        finally:
            os.close(real_root)


class ManagerMetadataDiagnosticTests(unittest.TestCase):
    def fixture(self, case="directory"):
        fixture = MetadataFixture(case)
        self.addCleanup(fixture.close)
        return fixture

    def safe(self, report):
        self.assertEqual(set(report["checks"]), set(diagnostic.CHECKS))
        self.assertTrue(all(type(value) is bool for value in report["checks"].values()))
        self.assertTrue(all(type(value) is bool for key, value in report.items() if key not in ("contract", "checks", "stage", "reason")))
        rendered = json.dumps(report)
        for value in (CID, "SENSITIVE", "SYNTHETIC-STORE", "123456", "999999", STORAGE):
            self.assertNotIn(value, rendered)
        self.assertFalse(report["sourceContentRead"])
        self.assertFalse(report["sourceWriteAttempted"])
        self.assertFalse(report["materialized"])
        self.assertFalse(report["certificateValidated"])
        self.assertFalse(report["deployed"])

    def test_directory_file_and_declared_nested_bind_metadata_are_supported_synthetically(self):
        for case in ("directory", "file", "nested"):
            with self.subTest(case=case):
                fixture = self.fixture(case)
                report = fixture.run()
                self.safe(report)
                self.assertTrue(report["completed"])
                self.assertEqual(report["stage"], "complete")
                self.assertEqual(report["reason"], "metadata_consistent")
                self.assertEqual(report["checks"]["selectedBindIsLeaf"], case == "file")
                self.assertEqual(report["checks"]["nestedDeclaredBindSelected"], case == "nested")
                self.assertTrue(fixture.source_flags)
                self.assertTrue(all(flags & os.O_PATH and not flags & (os.O_CREAT | os.O_TRUNC | os.O_WRONLY | os.O_RDWR) for flags in fixture.source_flags))
                for fd in fixture.opened:
                    with self.assertRaises(OSError):
                        os.fstat(fd)

    def test_fd_mount_id_mismatches_are_distinguished_without_printing_ids(self):
        for kind in ("bind", "leaf"):
            with self.subTest(kind=kind):
                fixture = self.fixture()
                setattr(fixture, kind + "_mount_id", 987654)
                report = fixture.run()
                self.safe(report)
                self.assertEqual((report["stage"], report["reason"]), ("path_mount_ids", "manager_mount_changed"))
                self.assertEqual(report["checks"]["bindRootFdMountMatches"], kind != "bind")
                self.assertEqual(report["checks"]["leafFdMountMatches"], kind != "leaf")

    def test_leaf_device_mismatch_is_a_separate_fixed_stage(self):
        fixture = self.fixture()
        fixture.mount_snapshots = [fixture.mountinfo.replace(fixture.device.encode(), b"0:999")]
        report = fixture.run()
        self.safe(report)
        self.assertEqual((report["stage"], report["reason"]), ("path_device", "manager_mount_changed"))
        self.assertTrue(report["checks"]["leafFdMountMatches"])
        self.assertFalse(report["checks"]["leafDeviceMatches"])

    def test_unreported_covering_mount_does_not_relabel_as_a_valid_bind(self):
        fixture = self.fixture()
        fixture.mount_snapshots = [fixture.mountinfo + f"200 100 {fixture.device} /other {fixture.storage} rw - tmpfs tmpfs rw\n".encode()]
        report = fixture.run()
        self.safe(report)
        self.assertEqual((report["stage"], report["reason"]), ("namespace_covering_mount", "manager_mount_required"))
        self.assertFalse(report["checks"]["coveringDestinationMatches"])
        self.assertFalse(report["checks"]["leafMetadataOnly"])

    def test_docker_mapping_and_namespace_mount_fences_have_distinct_stages(self):
        for kind in ("docker", "namespace"):
            with self.subTest(kind=kind):
                fixture = self.fixture()
                if kind == "docker":
                    fixture.inspections[1]["Mounts"][0]["RW"] = False
                else:
                    fixture.mount_snapshots[1] = fixture.mountinfo.replace(b"rw - ext4", b"ro - ext4")
                report = fixture.run()
                self.safe(report)
                self.assertEqual(report["reason"], "manager_mount_changed")
                self.assertEqual(report["stage"], "docker_mount_fence" if kind == "docker" else "covering_mount_fence")

    def test_diagnostic_uses_the_same_complete_mount_order_comparison(self):
        fixture = self.fixture("nested")
        fixture.inspections[1]["Mounts"].reverse()
        report = fixture.run()
        self.safe(report)
        self.assertTrue(report["completed"])
        self.assertTrue(report["checks"]["dockerMountsStable"])

    def test_manager_process_namespace_change_refuses_before_second_inspection(self):
        fixture = self.fixture()
        fixture.namespaces[1] = "mnt:[777777]"
        report = fixture.run()
        self.safe(report)
        self.assertEqual((report["stage"], report["reason"]), ("process_fence", "manager_process_changed"))

    def test_bind_root_leaf_identity_and_metadata_changes_remain_separate(self):
        for kind, stage, reason in (("bind", "bind_root_fence", "manager_mount_changed"),
                                    ("leaf", "leaf_identity_fence", "manager_source_changed"),
                                    ("metadata", "leaf_metadata_fence", "manager_source_unstable")):
            with self.subTest(kind=kind):
                fixture = self.fixture()
                setattr(fixture, "reopened_" + kind + "_changed", True)
                report = fixture.run()
                self.safe(report)
                self.assertEqual((report["stage"], report["reason"]), (stage, reason))

    def test_unsafe_or_symlink_leaf_never_acquires_readable_descriptor(self):
        for changes in ({"st_uid": 1000}, {"st_nlink": 2}, {"st_mode": stat.S_IFREG | 0o644}, {"st_mode": stat.S_IFLNK | 0o777}):
            fixture = self.fixture()
            fixture.unsafe_leaf = changes
            report = fixture.run()
            self.safe(report)
            self.assertEqual(report["reason"], "manager_source_not_protected")
            self.assertTrue(all(flags & os.O_PATH for flags in fixture.source_flags))

    def test_nonroot_and_unexpected_errors_are_categorical_and_never_forward_exception_text(self):
        with patch.object(diagnostic.os, "geteuid", return_value=1000), patch.object(diagnostic.manager, "_inspect") as inspect:
            report = diagnostic.diagnose(CID, STORAGE)
        self.safe(report)
        self.assertEqual(report["reason"], "manager_root_required")
        inspect.assert_not_called()
        with patch.object(diagnostic.os, "geteuid", return_value=0), patch.object(diagnostic.manager, "_inspect", side_effect=RuntimeError("SENSITIVE")):
            report = diagnostic.diagnose(CID, STORAGE)
        self.safe(report)
        self.assertEqual(report["reason"], "diagnostic_failed")

    def test_cli_invalid_input_never_echoes_values_or_argparse_errors(self):
        for args in ([], ["--manager-container-id", "SENSITIVE", "--manager-storage-path", STORAGE],
                     ["--manager-container-id", CID, "--manager-storage-path", "/SENSITIVE/../bad"],
                     ["--unknown", "SENSITIVE"], ["--help"]):
            result = subprocess.run(["python3", str(DIRECTORY / "diagnose_manager_source.py"), *args], capture_output=True, timeout=5, check=False)
            self.assertEqual(result.returncode, 1)
            self.assertEqual(result.stderr, b"")
            self.safe(json.loads(result.stdout))

    def test_real_opath_leaf_descriptor_cannot_read_even_a_synthetic_store(self):
        fixture = self.fixture()
        fd = os.open(fixture.leaf, os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC)
        try:
            self.assertTrue(stat.S_ISREG(os.fstat(fd).st_mode))
            with self.assertRaises(OSError) as caught:
                os.read(fd, 1)
            self.assertEqual(caught.exception.errno, errno.EBADF)
        finally:
            os.close(fd)


if __name__ == "__main__":
    unittest.main()

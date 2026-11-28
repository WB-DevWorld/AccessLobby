#!/usr/bin/env python3
"""Protected, metadata-only diagnosis of an existing local manager source.

No source content read, materialization, permission change, mount or container
operation. Run beside the same reviewed manager_source.py through the existing
authorized root host route. Output contains fixed categorical checks only.
"""
import argparse
import importlib.util
import json
import os
from pathlib import Path, PurePosixPath
import select
import sys


_spec = importlib.util.spec_from_file_location(
    "accesslobby_manager_metadata_subject", Path(__file__).with_name("manager_source.py"))
manager = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(manager)

CONTRACT = "accesslobby.private-iam-manager-source-diagnostic.v1"
REASONS = manager.REASONS | frozenset({"invalid_arguments", "diagnostic_failed", "interrupted"})
CHECKS = (
    "fullContainerId", "canonicalStoragePath", "rootOperator", "localDockerMetadata",
    "existingBindSelected", "selectedBindIsLeaf", "nestedDeclaredBindSelected",
    "processPinned", "cgroupMatches", "protectedRoot", "callerSharesMountNamespace",
    "rootFdMountKnownInManagerNamespace", "coveringDestinationMatches",
    "protectedPath", "leafMetadataOnly", "bindRootObserved",
    "bindFdMountKnownInManagerNamespace", "leafFdMountKnownInManagerNamespace",
    "bindRootFdMountMatches", "leafFdMountMatches", "leafDeviceMatches",
    "processStable", "dockerIdentityStable", "dockerMountsStable", "rootStable",
    "coveringMountStable", "bindRootIdentityStable", "leafIdentityStable", "leafMetadataStable",
)


def _report():
    return {"contract": CONTRACT, "completed": False, "metadataConsistent": False,
            "sourceContentRead": False, "sourceWriteAttempted": False,
            "materialized": False, "certificateValidated": False, "deployed": False,
            "stage": "arguments", "reason": "diagnostic_failed",
            "checks": dict.fromkeys(CHECKS, False)}


class _Probe:
    def __init__(self, report):
        self.report = report
        self.checks = report["checks"]
        self.proc_fd = self.root_fd = self.pid_fd = self.source_fd = None

    def close(self):
        for name in ("source_fd", "root_fd", "proc_fd", "pid_fd"):
            fd = getattr(self, name)
            if fd is not None:
                os.close(fd)
                setattr(self, name, None)

    def require(self, condition, reason):
        if not condition:
            raise manager.Refusal(reason)

    def stage(self, value):
        self.report["stage"] = value

    def walk(self, reopened=False):
        """Open every source component O_PATH: even the leaf is unreadable."""
        self.stage("reopen_path_components" if reopened else "path_components")
        current = os.dup(self.root_fd)
        bind = None
        try:
            for index, name in enumerate(self.path.parts[1:], 1):
                leaf = index == len(self.path.parts) - 1
                flags = os.O_PATH | os.O_NOFOLLOW | os.O_CLOEXEC | (0 if leaf else os.O_DIRECTORY)
                child = os.open(name, flags, dir_fd=current)
                os.close(current)
                current = child
                info = os.fstat(current)
                if leaf:
                    manager._properties(info)
                    if not reopened:
                        self.checks["leafMetadataOnly"] = True
                else:
                    manager._protected_directory(info)
                if PurePosixPath(*self.path.parts[:index + 1]) == self.mount["point"]:
                    bind = (manager._identity(info), info.st_mode, info.st_uid, info.st_gid, manager._mount_id(current))
            leaf_mount = manager._mount_id(current)
            if not reopened:
                self.checks["protectedPath"] = True
                self.checks["bindRootObserved"] = bind is not None
                self.checks["bindFdMountKnownInManagerNamespace"] = bind is not None and any(row["id"] == bind[-1] for row in self.rows)
                self.checks["leafFdMountKnownInManagerNamespace"] = any(row["id"] == leaf_mount for row in self.rows)
                self.checks["bindRootFdMountMatches"] = bind is not None and bind[-1] == self.mount["id"]
                self.checks["leafFdMountMatches"] = leaf_mount == self.mount["id"]
                self.checks["leafDeviceMatches"] = f"{os.major(info.st_dev)}:{os.minor(info.st_dev)}" == self.mount["device"]
            self.stage("reopen_path_mount_ids" if reopened else "path_mount_ids")
            self.require(bind is not None and bind[-1] == self.mount["id"] and leaf_mount == self.mount["id"], "manager_mount_changed")
            self.stage("reopen_path_device" if reopened else "path_device")
            self.require(f"{os.major(info.st_dev)}:{os.minor(info.st_dev)}" == self.mount["device"], "manager_mount_changed")
            result, current = current, None
            return result, bind
        finally:
            if current is not None:
                os.close(current)

    def run(self, container_id, storage_path):
        self.container_id = manager._container_id(container_id)
        self.checks["fullContainerId"] = True
        self.path = manager._storage_path(storage_path)
        self.checks["canonicalStoragePath"] = True
        self.stage("root_operator")
        self.require(os.geteuid() == 0, "manager_root_required")
        self.checks["rootOperator"] = True
        self.stage("local_docker_metadata")
        self.baseline = manager._inspect(self.container_id)
        self.checks["localDockerMetadata"] = True
        self.stage("existing_bind_selection")
        self.mapping = manager._selected_mount(self.baseline["Mounts"], self.path)
        self.checks["existingBindSelected"] = True
        self.checks["selectedBindIsLeaf"] = self.mapping["Destination"] == str(self.path)
        self.checks["nestedDeclaredBindSelected"] = any(
            manager._contains(manager._storage_path(item["Destination"]), PurePosixPath(self.mapping["Destination"])) and
            item["Destination"] != self.mapping["Destination"] for item in self.baseline["Mounts"])
        self.stage("process_pin")
        pid = self.baseline["State"]["Pid"]
        self.proc_fd = os.open("/proc/" + str(pid), os.O_PATH | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC)
        self.pid_fd = os.pidfd_open(pid, 0)
        self.start = manager._process_start(manager._read_proc(self.proc_fd, "stat", 8192))
        self.namespace = manager._namespace(self.proc_fd)
        self.checks["processPinned"] = True
        self.stage("cgroup")
        self.checks["cgroupMatches"] = manager._cgroup_matches(manager._read_proc(self.proc_fd, "cgroup", 16384), self.container_id)
        self.require(self.checks["cgroupMatches"], "manager_cgroup_unconfirmed")
        self.stage("namespace_root")
        self.root_fd = os.open("root", os.O_PATH | os.O_DIRECTORY | os.O_CLOEXEC, dir_fd=self.proc_fd)
        manager._protected_directory(os.fstat(self.root_fd))
        self.root_identity = (manager._identity(os.fstat(self.root_fd)), manager._mount_id(self.root_fd))
        self.checks["protectedRoot"] = True
        # This is an observation, not an added acceptance condition.
        self.checks["callerSharesMountNamespace"] = os.readlink("/proc/self/ns/mnt") == self.namespace
        self.stage("namespace_covering_mount")
        self.rows = manager._mounts(manager._read_proc(self.proc_fd, "mountinfo", 1024 * 1024))
        self.mount = manager._covering_mount(self.rows, self.path)
        self.checks["rootFdMountKnownInManagerNamespace"] = any(row["id"] == self.root_identity[-1] for row in self.rows)
        self.checks["coveringDestinationMatches"] = str(self.mount["point"]) == self.mapping["Destination"]
        self.require(self.checks["coveringDestinationMatches"], "manager_mount_required")
        self.source_fd, self.bind_identity = self.walk()
        self.source_stamp = manager._stamp(os.fstat(self.source_fd))
        self.fence()
        self.report.update(completed=True, metadataConsistent=True, stage="complete", reason="metadata_consistent")

    def fence(self):
        self.stage("process_fence")
        poll = select.poll()
        poll.register(self.pid_fd, select.POLLIN)
        self.checks["processStable"] = (not poll.poll(0) and
            manager._process_start(manager._read_proc(self.proc_fd, "stat", 8192)) == self.start and
            manager._namespace(self.proc_fd) == self.namespace)
        self.require(self.checks["processStable"], "manager_process_changed")
        self.stage("cgroup_fence")
        self.require(manager._cgroup_matches(manager._read_proc(self.proc_fd, "cgroup", 16384), self.container_id), "manager_cgroup_unconfirmed")
        self.stage("docker_identity_fence")
        current = manager._inspect(self.container_id)
        self.checks["dockerIdentityStable"] = all(current[key] == self.baseline[key] for key in ("State", "Id", "Image", "RestartCount"))
        self.require(self.checks["dockerIdentityStable"], "manager_process_changed")
        self.stage("docker_mount_fence")
        self.checks["dockerMountsStable"] = manager._docker_mounts_snapshot(current["Mounts"]) == manager._docker_mounts_snapshot(self.baseline["Mounts"])
        self.require(self.checks["dockerMountsStable"], "manager_mount_changed")
        self.stage("root_fence")
        root = os.open("root", os.O_PATH | os.O_DIRECTORY | os.O_CLOEXEC, dir_fd=self.proc_fd)
        try:
            manager._protected_directory(os.fstat(root))
            self.checks["rootStable"] = (manager._identity(os.fstat(root)), manager._mount_id(root)) == self.root_identity
            self.require(self.checks["rootStable"], "manager_process_changed")
        finally:
            os.close(root)
        self.stage("covering_mount_fence")
        current_rows = manager._mounts(manager._read_proc(self.proc_fd, "mountinfo", 1024 * 1024))
        self.checks["coveringMountStable"] = manager._covering_mount(current_rows, self.path) == self.mount
        self.require(self.checks["coveringMountStable"], "manager_mount_changed")
        reopened, bind = self.walk(reopened=True)
        try:
            self.stage("bind_root_fence")
            self.checks["bindRootIdentityStable"] = bind == self.bind_identity
            self.require(self.checks["bindRootIdentityStable"], "manager_mount_changed")
            current = os.fstat(reopened)
            self.stage("leaf_identity_fence")
            self.checks["leafIdentityStable"] = manager._identity(current) == self.source_stamp[0]
            self.require(self.checks["leafIdentityStable"], "manager_source_changed")
            self.stage("leaf_metadata_fence")
            self.checks["leafMetadataStable"] = (manager._stamp(current) == self.source_stamp == manager._stamp(os.fstat(self.source_fd)))
            self.require(self.checks["leafMetadataStable"], "manager_source_unstable")
        finally:
            os.close(reopened)


def diagnose(container_id, storage_path):
    report = _report()
    probe = _Probe(report)
    try:
        probe.run(container_id, storage_path)
    except (Exception, KeyboardInterrupt) as error:
        reason = "interrupted" if isinstance(error, KeyboardInterrupt) else str(error) if isinstance(error, manager.Refusal) else "manager_proc_unavailable" if isinstance(error, (OSError, AttributeError)) else "diagnostic_failed"
        report["reason"] = reason if reason in REASONS else "diagnostic_failed"
    finally:
        probe.close()
    return report


class _Parser(argparse.ArgumentParser):
    def error(self, _message):
        raise manager.Refusal("invalid_arguments")


def main(argv=None):
    try:
        parser = _Parser(description=__doc__, add_help=False)
        parser.add_argument("--manager-container-id", required=True)
        parser.add_argument("--manager-storage-path", required=True)
        args = parser.parse_args(argv)
        report = diagnose(args.manager_container_id, args.manager_storage_path)
    except (Exception, KeyboardInterrupt) as error:
        report = _report()
        reason = "interrupted" if isinstance(error, KeyboardInterrupt) else str(error) if isinstance(error, manager.Refusal) else "diagnostic_failed"
        report["reason"] = reason if reason in REASONS else "diagnostic_failed"
    print(json.dumps(report, sort_keys=True))
    return 0 if report["completed"] else 1


if __name__ == "__main__":
    sys.exit(main())

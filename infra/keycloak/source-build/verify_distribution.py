#!/usr/bin/env python3
"""Verify real source-built distribution contents without replacing any libraries."""

import argparse
import hashlib
import io
import json
from pathlib import Path
import stat
import tarfile
import zipfile


def require_unique_member_paths(paths) -> None:
    seen = set()
    for path in paths:
        if path in seen:
            raise ValueError("duplicate_archive_member_path: " + path)
        seen.add(path)


def inspect(archive: Path, pins: dict) -> dict:
    jars = {}
    licenses = []
    # A valid TAR can contain a JAR whose ZIP directory is found by is_zipfile.
    # Prefer the outer TAR format so member checks cover its actual inventory.
    if zipfile.is_zipfile(archive) and not tarfile.is_tarfile(archive):
        with zipfile.ZipFile(archive) as source:
            members = source.infolist()
            require_unique_member_paths(item.filename for item in members)
            for item in members:
                kind = stat.S_IFMT(item.external_attr >> 16)
                if kind not in ({0, stat.S_IFDIR} if item.is_dir() else {0, stat.S_IFREG}):
                    raise ValueError("archive_member_type_refused")
                if item.filename.endswith(".jar") and not item.is_dir():
                    jars[item.filename] = source.read(item)
                if "license" in item.filename.lower() and not item.is_dir():
                    licenses.append({"path": item.filename, "sha256": hashlib.sha256(source.read(item)).hexdigest()})
    else:
        with tarfile.open(archive) as source:
            members = source.getmembers()
            require_unique_member_paths(item.name for item in members)
            for item in members:
                if item.isdir():
                    continue
                if not item.isfile():
                    # A linked .jar may refer to bytes with a non-JAR name.
                    # Omitting it would falsely certify a complete inventory.
                    raise ValueError("archive_member_type_refused")
                if item.name.endswith(".jar"):
                    jars[item.name] = source.extractfile(item).read()
                if "license" in item.name.lower():
                    licenses.append({"path": item.name, "sha256": hashlib.sha256(source.extractfile(item).read()).hexdigest()})
    runtime = pins["runtimeDependencies"]
    managed_tests = pins["managedTestDependencies"]
    if (
        len(runtime) != 1
        or runtime[0]["coordinate"].split(":")[:2] != ["com.google.guava", "guava"]
        or runtime[0].get("scope") != "compile"
    ):
        raise ValueError("exact_runtime_guava_role_required")
    if (
        len(managed_tests) != 1
        or managed_tests[0]["coordinate"].split(":")[:2] != ["com.google.guava", "failureaccess"]
        or managed_tests[0].get("scope") != "test"
        or managed_tests[0].get("module") != "quarkus/deployment"
        or managed_tests[0].get("mustNotBePackaged") is not True
    ):
        raise ValueError("exact_managed_test_failureaccess_role_required")
    forbidden = {
        "META-INF/maven/com.google.guava/failureaccess/pom.properties",
        "com/google/common/util/concurrent/internal/InternalFutureFailureAccess.class",
        "com/google/common/util/concurrent/internal/InternalFutures.class",
    }
    for path, content in jars.items():
        with zipfile.ZipFile(io.BytesIO(content)) as jar:
            if forbidden.intersection(jar.namelist()):
                raise ValueError("test_only_dependency_packaged: failureaccess")
    runtime_jars = jars  # All JARs shipped in this server distribution are covered.
    selected = []
    for dependency in pins["runtimeDependencies"]:
        group, artifact, version = dependency["coordinate"].split(":")
        metadata = f"META-INF/maven/{group}/{artifact}/pom.properties"
        found = []
        for path, content in runtime_jars.items():
            with zipfile.ZipFile(io.BytesIO(content)) as jar:
                if metadata not in jar.namelist():
                    continue
                properties = dict(
                    line.split("=", 1) for line in jar.read(metadata).decode().splitlines()
                    if "=" in line and not line.startswith("#")
                )
            actual = hashlib.sha256(content).hexdigest()
            if properties.get("version") != version or actual != dependency["sha256"]:
                raise ValueError("packaged_dependency_mismatch: " + path)
            found.append({"path": path, "coordinate": dependency["coordinate"], "sha256": actual})
        if len(found) != 1:
            raise ValueError("exactly_one_packaged_dependency_required: " + dependency["coordinate"])
        selected.extend(found)
    if not any(
        item["path"].endswith("/LICENSE.txt")
        and item["sha256"] == pins["source"]["licenseSha256"]
        for item in licenses
    ):
        raise ValueError("exact_upstream_license_required")
    return {
        "contract": "accesslobby.keycloak-owned-distribution.v1",
        "status": "packaged_dependencies_verified_not_runtime_accepted",
        "archiveSha256": hashlib.sha256(archive.read_bytes()).hexdigest(),
        "archiveBytes": archive.stat().st_size,
        "runtimeJarCount": len(runtime_jars),
        "dependencies": selected,
        "packagedFailureaccessCount": 0,
        "licenseFiles": licenses,
        "fullVulnerabilityScanAccepted": False,
        "upgradeOrRuntimeAccepted": False,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    pins = json.loads(Path(__file__).with_name("pins.json").read_text())
    result = inspect(args.archive, pins)
    args.output.write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()

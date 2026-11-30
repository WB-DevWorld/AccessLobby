#!/usr/bin/env python3
"""Prepare the pinned, explicitly modified Keycloak source outside this repository."""

from __future__ import annotations

import argparse
import difflib
import gzip
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import tarfile
import tempfile
import urllib.request
import xml.etree.ElementTree as ET


ROOT = Path(__file__).resolve().parents[3]
MANIFEST = Path(__file__).with_name("pins.json")
MAX_ARCHIVE_BYTES = 128 * 1024 * 1024
NS = {"m": "http://maven.apache.org/POM/4.0.0"}
ANCHOR = "    <dependencyManagement>\n\n        <dependencies>\n"
OVERRIDE = """            <!-- AccessLobby-owned security patch; preserve the upstream platform. -->
            <dependency>
                <groupId>com.google.guava</groupId>
                <artifactId>guava</artifactId>
                <version>33.7.2-jre</version>
                <exclusions>
                    <exclusion>
                        <groupId>com.google.code.findbugs</groupId>
                        <artifactId>jsr305</artifactId>
                    </exclusion>
                    <exclusion>
                        <groupId>com.google.guava</groupId>
                        <artifactId>listenablefuture</artifactId>
                    </exclusion>
                </exclusions>
            </dependency>
            <dependency>
                <groupId>com.google.guava</groupId>
                <artifactId>failureaccess</artifactId>
                <version>1.0.3</version>
            </dependency>

"""


def digest(path: Path) -> str:
    with path.open("rb") as source:
        result = hashlib.file_digest(source, "sha256")
    return result.hexdigest()


def require_outside_repo(path: Path) -> Path:
    resolved = path.resolve()
    if resolved == ROOT or ROOT in resolved.parents:
        raise ValueError("vendor_source_must_remain_outside_repository")
    return resolved


def fetch_verified(pin: dict, cache: Path) -> Path:
    """Use normal HTTPS certificate validation and fail on any checksum mismatch."""
    target = cache / pin["filename"]
    if target.exists() or target.is_symlink():
        verify_artifact(target, pin, "cached_artifact_hash_mismatch")
        return target
    if not pin["url"].startswith("https://"):
        raise ValueError("https_source_required")
    descriptor, name = tempfile.mkstemp(prefix="." + target.name + ".", suffix=".partial", dir=cache)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as output:
            with urllib.request.urlopen(pin["url"], timeout=60) as response:
                size = 0
                while chunk := response.read(min(1024 * 1024, MAX_ARCHIVE_BYTES + 1 - size)):
                    size += len(chunk)
                    if size > MAX_ARCHIVE_BYTES:
                        raise ValueError("artifact_size_refused")
                    output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        verify_artifact(temporary, pin, "downloaded_artifact_hash_mismatch")
        try:
            os.link(temporary, target, follow_symlinks=False)
        except FileExistsError:
            verify_artifact(target, pin, "cached_artifact_hash_mismatch")
    finally:
        temporary.unlink(missing_ok=True)
    return target


def verify_artifact(path: Path, pin: dict, hash_reason: str) -> None:
    """Bound archive reads and refuse links/devices before hashing cache bytes."""
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY)
    except OSError as error:
        raise ValueError("artifact_file_refused") from error
    with os.fdopen(descriptor, "rb") as source:
        info = os.fstat(source.fileno())
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("artifact_file_refused")
        if not 0 < info.st_size <= MAX_ARCHIVE_BYTES:
            raise ValueError("artifact_size_refused")
        result, size = hashlib.sha256(), 0
        while chunk := source.read(min(1024 * 1024, info.st_size + 1 - size)):
            size += len(chunk)
            if size > info.st_size:
                raise ValueError("artifact_size_refused")
            result.update(chunk)
        if size != info.st_size:
            raise ValueError("artifact_size_refused")
        if result.hexdigest() != pin["sha256"]:
            raise ValueError(hash_reason)


def patch_pom(original: bytes, pins: dict) -> bytes:
    expected = pins["source"]["rootPomSha256"]
    if hashlib.sha256(original).hexdigest() != expected:
        raise ValueError("upstream_pom_hash_mismatch")
    text = original.decode("utf-8")
    if text.count(ANCHOR) != 1:
        raise ValueError("upstream_dependency_management_anchor_changed")
    patched = text.replace(ANCHOR, ANCHOR + OVERRIDE, 1).encode("utf-8")
    root = ET.fromstring(patched)
    for name in ("quarkus.version", "quarkus.build.version"):
        if root.findtext("m:properties/m:" + name, namespaces=NS) != pins["quarkusVersion"]:
            raise ValueError("quarkus_platform_changed")
    selected = {
        d.findtext("m:artifactId", namespaces=NS): d.findtext("m:version", namespaces=NS)
        for d in root.findall("m:dependencyManagement/m:dependencies/m:dependency", NS)
        if d.findtext("m:groupId", namespaces=NS) == "com.google.guava"
    }
    if selected != {"guava": "33.7.2-jre", "failureaccess": "1.0.3"}:
        raise ValueError("unexpected_guava_dependency_management")
    return patched


def cold_build_extensions(original: bytes, pins: dict) -> bytes:
    """Omit only the optional optimizer loader; preserve every project plugin/check."""
    if hashlib.sha256(original).hexdigest() != pins["coldBuild"]["upstreamExtensionsSha256"]:
        raise ValueError("upstream_extensions_hash_mismatch")
    root = ET.fromstring(original)
    if root.tag != "extensions" or len(root) != 1:
        raise ValueError("unexpected_upstream_extensions")
    extension = root[0]
    selected = {child.tag: child.text for child in extension}
    if selected != {
        "groupId": "org.apache.maven.extensions",
        "artifactId": "maven-build-cache-extension",
        "version": "1.2.0",
    }:
        raise ValueError("unexpected_upstream_extensions")
    text, count = re.subn(
        r"    <extension>\n.*?    </extension>\n",
        "    <!-- AccessLobby cold build: optional cache loader omitted; tests/checks unchanged. -->\n",
        original.decode("utf-8"), count=1, flags=re.DOTALL,
    )
    if count != 1 or len(ET.fromstring(text)):
        raise ValueError("unexpected_upstream_extensions")
    return text.encode("utf-8")


def source_bundle(checkout: Path, destination: Path) -> str:
    """Freeze the entire prepared tree, with deterministic archive metadata."""
    with destination.open("xb") as raw:
        with gzip.GzipFile(filename="", mode="wb", fileobj=raw, mtime=0) as compressed:
            with tarfile.open(fileobj=compressed, mode="w", format=tarfile.PAX_FORMAT) as output:
                for path in [checkout, *sorted(checkout.rglob("*"))]:
                    relative = path.relative_to(checkout)
                    name = "keycloak" if str(relative) == "." else "keycloak/" + relative.as_posix()
                    item = output.gettarinfo(str(path), arcname=name)
                    item.uid = item.gid = 0
                    item.uname = item.gname = ""
                    item.mtime = 0
                    item.pax_headers = {}
                    if item.isfile():
                        item.mode = 0o755 if item.mode & 0o111 else 0o644
                        with path.open("rb") as content:
                            output.addfile(item, content)
                    else:
                        item.mode = 0o755 if item.isdir() else 0o777
                        output.addfile(item)
    return digest(destination)


def prepare(work_dir: Path, cache: Path, pins: dict) -> dict:
    work_dir = require_outside_repo(work_dir)
    cache = require_outside_repo(cache)
    if work_dir.exists():
        raise ValueError("fresh_work_directory_required")
    cache.mkdir(parents=True, exist_ok=True)
    archive = fetch_verified(pins["source"], cache)
    # Validate every member before creating output; data_filter also checks links.
    with tarfile.open(archive) as source:
        members = source.getmembers()
        prefix = pins["source"]["directory"] + "/"
        for member in members:
            if ".." in Path(member.name).parts:
                raise ValueError("unexpected_source_archive_member")
            if not member.name.startswith(prefix) or member.name == prefix:
                if member.name.rstrip("/") != prefix.rstrip("/"):
                    raise ValueError("unexpected_source_archive_member")
            tarfile.data_filter(member, str(work_dir))
        work_dir.mkdir(parents=True)
        source.extractall(work_dir, members=members, filter="data")
    checkout = work_dir / pins["source"]["directory"]
    for name, expected in (
        (".mvn/wrapper/maven-wrapper.properties", pins["source"]["wrapperPropertiesSha256"]),
        ("LICENSE.txt", pins["source"]["licenseSha256"]),
        ("quarkus/runtime/pom.xml", pins["source"]["runtimePomSha256"]),
    ):
        if digest(checkout / name) != expected:
            raise ValueError("upstream_provenance_file_mismatch: " + name)
    pom = checkout / "pom.xml"
    original = pom.read_bytes()
    patched = patch_pom(original, pins)
    if hashlib.sha256(patched).hexdigest() != pins["source"]["patchedRootPomSha256"]:
        raise ValueError("patched_pom_hash_mismatch")
    extensions = checkout / ".mvn/extensions.xml"
    original_extensions = extensions.read_bytes()
    cold_extensions = cold_build_extensions(original_extensions, pins)
    if hashlib.sha256(cold_extensions).hexdigest() != pins["coldBuild"]["coldExtensionsSha256"]:
        raise ValueError("cold_extensions_hash_mismatch")
    (work_dir / "upstream-extensions.xml").write_bytes(original_extensions)
    extensions.write_bytes(cold_extensions)
    # Record the exact minimal patch and unchanged upstream license before mutation.
    difference = "".join(difflib.unified_diff(
        original.decode().splitlines(keepends=True),
        patched.decode().splitlines(keepends=True),
        fromfile="a/pom.xml", tofile="b/pom.xml",
    ))
    (work_dir / "guava-dependency-management.patch").write_text(difference)
    pom.write_bytes(patched)
    bundle = work_dir / "owned-keycloak-source.tar.gz"
    bundle_sha256 = source_bundle(checkout, bundle)
    result = {
        "contract": "accesslobby.keycloak-owned-source.v2",
        "status": "prepared_unqualified",
        "upstreamVersion": pins["upstreamVersion"],
        "upstreamCommit": pins["source"]["commit"],
        "derivativeVersion": pins["derivativeVersion"],
        "sourceArchiveSha256": digest(archive),
        "sourceDirectory": str(checkout),
        "sourceBundle": str(bundle),
        "sourceBundleSha256": bundle_sha256,
        "baselinePomSha256": hashlib.sha256(original).hexdigest(),
        "patchedPomSha256": digest(pom),
        "patchSha256": digest(work_dir / "guava-dependency-management.patch"),
        "coldBuild": {
            "upstreamExtensionsSha256": hashlib.sha256(original_extensions).hexdigest(),
            "coldExtensionsSha256": digest(extensions),
            "omitted": "optional maven-build-cache-extension:1.2.0 loader only",
            "testsOrRequiredPluginsDisabled": False,
        },
        "licenseSha256": digest(checkout / "LICENSE.txt"),
        "quarkusVersion": pins["quarkusVersion"],
        "runtimeDependencies": {"com.google.guava:guava": "33.7.2-jre:compile"},
        "managedTestDependencies": {"com.google.guava:failureaccess": "1.0.3:test@quarkus/deployment"},
        "packagedFailureaccessAllowed": False,
        "buildOrRuntimeAccepted": False,
    }
    (work_dir / "prepared-source.json").write_text(json.dumps(result, indent=2) + "\n")
    return result


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work-dir", type=Path, required=True)
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(prepare(args.work_dir, args.cache, json.loads(MANIFEST.read_text())), indent=2))


if __name__ == "__main__":
    main()

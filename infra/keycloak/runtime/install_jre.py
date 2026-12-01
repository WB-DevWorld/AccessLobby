#!/usr/bin/env python3
"""Verify and unpack the pinned public JRE in a build stage, never at startup."""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import shutil
import stat
import tarfile
import tempfile


class InputRefused(ValueError):
    pass


def _relative(name: str, root: str) -> PurePosixPath:
    if "\\" in name or "\x00" in name:
        raise InputRefused("archive_path_invalid")
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts or not path.parts or path.parts[0] != root:
        raise InputRefused("archive_path_outside_root")
    return PurePosixPath(*path.parts[1:])


def _link_target(member: PurePosixPath, target: str, root: str, hard: bool) -> PurePosixPath:
    if "\\" in target or "\x00" in target or PurePosixPath(target).is_absolute():
        raise InputRefused("archive_link_outside_root")
    if hard:
        return _relative(target, root)
    parts: list[str] = list(member.parent.parts)
    for part in PurePosixPath(target).parts:
        if part == "..":
            if not parts:
                raise InputRefused("archive_link_outside_root")
            parts.pop()
        elif part != ".":
            parts.append(part)
    return PurePosixPath(*parts)


def verify_archive(archive: Path, specification: dict) -> None:
    details = archive.lstat()
    if not stat.S_ISREG(details.st_mode) or details.st_size != specification["bytes"]:
        raise InputRefused("archive_type_or_size_mismatch")
    digest = hashlib.sha256()
    with archive.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    if digest.hexdigest() != specification["sha256"]:
        raise InputRefused("archive_checksum_mismatch")


def install(archive: Path, destination: Path, specification: dict) -> dict:
    verify_archive(archive, specification)
    if destination.exists() or destination.is_symlink():
        raise InputRefused("destination_already_exists")
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.parent.is_symlink():
        raise InputRefused("destination_parent_symlink")
    total = 0
    seen: set[str] = set()
    deferred: list[tuple[PurePosixPath, tarfile.TarInfo]] = []
    with tempfile.TemporaryDirectory(prefix=".verified-jre-", dir=destination.parent) as temporary:
        stage = Path(temporary) / "jre"
        stage.mkdir(mode=0o755)
        physical_root = stage.resolve(strict=True)
        with tarfile.open(archive, mode="r:gz") as bundle:
            for count, member in enumerate(bundle, start=1):
                if count > specification["maxMembers"]:
                    raise InputRefused("archive_member_budget_exceeded")
                relative = _relative(member.name, specification["rootDirectory"])
                key = str(relative)
                if key in seen:
                    raise InputRefused("archive_duplicate_path")
                seen.add(key)
                total += member.size
                if total > specification["maxUnpackedBytes"]:
                    raise InputRefused("archive_size_budget_exceeded")
                output = stage.joinpath(*relative.parts)
                if member.isdir():
                    output.mkdir(mode=0o755, parents=True, exist_ok=True)
                elif member.isfile():
                    output.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
                    with bundle.extractfile(member) as source, output.open("xb") as target:
                        shutil.copyfileobj(source, target, 1024 * 1024)
                    output.chmod(0o755 if member.mode & 0o111 else 0o644)
                elif member.issym() or member.islnk():
                    _link_target(relative, member.linkname, specification["rootDirectory"], member.islnk())
                    deferred.append((relative, member))
                else:
                    raise InputRefused("archive_special_file_refused")
        # Files are complete before links are created, preventing a link from redirecting a write.
        for relative, member in deferred:
            output = stage.joinpath(*relative.parts)
            if output.exists() or output.is_symlink():
                raise InputRefused("archive_link_collision")
            normalized = _link_target(relative, member.linkname, specification["rootDirectory"], member.islnk())
            target = stage.joinpath(*normalized.parts)
            raw_target = target if member.islnk() else output.parent / member.linkname
            try:
                # Lexically cancelling an alias with '..' differs from real
                # filesystem resolution. Check the latter before publication.
                resolved = raw_target.resolve()
                parent = output.parent.resolve()
            except (OSError, RuntimeError):
                raise InputRefused("archive_link_target_missing_or_chained") from None
            if resolved != physical_root and physical_root not in resolved.parents:
                raise InputRefused("archive_link_outside_root")
            if (parent != physical_root.joinpath(*relative.parent.parts)
                    or resolved != physical_root.joinpath(*normalized.parts)
                    or not resolved.exists()
                    or any(path.is_symlink() for path in (raw_target, *raw_target.parents)
                           if stage in path.parents)):
                raise InputRefused("archive_link_target_missing_or_chained")
            output.parent.mkdir(mode=0o755, parents=True, exist_ok=True)
            if member.islnk():
                if not target.is_file():
                    raise InputRefused("archive_hardlink_target_not_file")
                os.link(target, output)
            else:
                output.symlink_to(member.linkname)
        release = {}
        for line in (stage / "release").read_text(encoding="utf-8").splitlines():
            if "=" in line:
                name, value = line.split("=", 1)
                release[name] = value.strip('"')
        if release.get("JAVA_VERSION") != specification["javaVersion"]:
            raise InputRefused("java_release_version_mismatch")
        if release.get("JAVA_RUNTIME_VERSION") != specification["javaRuntimeVersion"]:
            raise InputRefused("java_runtime_version_mismatch")
        if release.get("OS_ARCH") != "x86_64" or release.get("OS_NAME") != "Linux":
            raise InputRefused("java_platform_mismatch")
        for required in ("bin/java", "lib/server/libjvm.so", "lib/security/cacerts"):
            if not (stage / required).is_file():
                raise InputRefused("java_required_file_missing")
        os.rename(stage, destination)
    return {"contract": "accesslobby.owned-jre-input.v1", "verified": True,
            "sha256": specification["sha256"], "bytes": specification["bytes"],
            "javaRuntimeVersion": release["JAVA_RUNTIME_VERSION"], "unpackedBytes": total}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--manifest", required=True, type=Path)
    parser.add_argument("--archive", required=True, type=Path)
    parser.add_argument("--destination", required=True, type=Path)
    args = parser.parse_args()
    specification = json.loads(args.manifest.read_text())["jre"]
    try:
        result = install(args.archive, args.destination, specification)
    except (InputRefused, OSError, tarfile.TarError, UnicodeError) as error:
        # No environment, response body, credential, or arbitrary archive content is printed.
        raise SystemExit("JRE input refused: " + (str(error) if isinstance(error, InputRefused) else type(error).__name__))
    print(json.dumps(result, sort_keys=True))


if __name__ == "__main__":
    main()

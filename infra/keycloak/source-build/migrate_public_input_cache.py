#!/usr/bin/env python3
"""Gate the single immutable public-input cache migration; never trust its bytes.

The workflow must always run the current emitter after this transport-only gate.
No cache location is accepted from callers: failed restores may remove only the
literal cache child of the workflow's fresh owned private IAM build directory.
"""
from __future__ import annotations

from contextlib import ExitStack
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
from typing import Mapping

from prepare import ROOT


BASELINE_CACHE_KEY = "iam-public-inputs-v1-Linux-X64-e06d5f8dec778cd3e27e2a4803a245d33f12125a2bffa21d2972089b852b3ab7"
BASELINE_HASHES = {
    "infra/keycloak/runtime/packages.lock.json": "4031833ac5a9d6ca00f0a0fead9821ea211e297774169a3165403ece9c1914ec",
    "infra/keycloak/source-build/pins.json": "0ef1deadda4fcb6bdf08de26442dc6e2005f3934fe213a2a10ffd73555dc9262",
}
CONTRACT = "accesslobby.iam-public-input-cache-migration.v1"
ERRORS = frozenset({"cache_migration_arguments_refused", "cache_migration_environment_refused",
                    "cache_migration_key_refused", "cache_migration_baseline_refused",
                    "cache_migration_cleanup_refused"})


class MigrationRefused(ValueError):
    pass


def require(condition: bool, reason: str) -> None:
    if not condition:
        raise MigrationRefused(reason)


def baseline_compatible(root: Path | None = None) -> bool:
    root = ROOT if root is None else root
    try:
        for name, expected in BASELINE_HASHES.items():
            descriptor = os.open(root / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
            with os.fdopen(descriptor, "rb") as source:
                info = os.fstat(source.fileno())
                # These two committed manifests are small; no substituted FIFO,
                # link or arbitrarily large restored object can stall this gate.
                if not stat.S_ISREG(info.st_mode) or not 0 < info.st_size <= 1024 * 1024:
                    return False
                body = source.read(info.st_size + 1)
                if len(body) != info.st_size or hashlib.sha256(body).hexdigest() != expected:
                    return False
        return True
    except OSError:
        return False


def discard_failed_restore(environment: Mapping[str, str]) -> None:
    """Remove only this job's fixed cache child, without following any links."""
    reason = "cache_migration_cleanup_refused"
    raw = environment.get("RUNNER_TEMP")
    require(isinstance(raw, str) and bool(raw) and "\x00" not in raw, reason)
    temporary = Path(raw)
    require(temporary.is_absolute() and temporary != Path("/") and ".." not in temporary.parts, reason)
    require(temporary != ROOT and ROOT not in temporary.parents, reason)
    require(shutil.rmtree.avoids_symlink_attacks, reason)
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    try:
        with ExitStack() as stack:
            def open_directory(name, parent=None):
                descriptor = os.open(name, flags, dir_fd=parent)
                stack.callback(os.close, descriptor)
                return descriptor

            # Open each ancestor relative to the preceding descriptor. A link
            # introduced between checks cannot redirect deletion elsewhere.
            descriptor = open_directory(temporary.anchor)
            for component in temporary.parts[1:]:
                descriptor = open_directory(component, descriptor)
            info = os.fstat(descriptor)
            require(info.st_uid == os.geteuid() and info.st_mode & 0o022 == 0, reason)
            owner = open_directory("accesslobby-iam-build", descriptor)
            info = os.fstat(owner)
            require(info.st_uid == os.geteuid() and stat.S_IMODE(info.st_mode) == 0o700, reason)
            try:
                cached = os.stat("cache", dir_fd=owner, follow_symlinks=False)
            except FileNotFoundError:
                return
            require(stat.S_ISDIR(cached.st_mode) and cached.st_uid == os.geteuid(), reason)
            cache = open_directory("cache", owner)
            opened = os.fstat(cache)
            require((opened.st_dev, opened.st_ino) == (cached.st_dev, cached.st_ino), reason)
            # CPython's fd-based implementation unlinks internal symlinks; it
            # never traverses their external targets. Neither ancestor is removed.
            shutil.rmtree("cache", dir_fd=owner)
            try:
                os.stat("cache", dir_fd=owner, follow_symlinks=False)
            except FileNotFoundError:
                return
            raise MigrationRefused(reason)
    except (OSError, ValueError) as error:
        raise MigrationRefused(reason) from error


def validate_restore(environment: Mapping[str, str], root: Path | None = None) -> str:
    outcome = environment.get("AL_IAM_CACHE_OUTCOME")
    primary = environment.get("AL_IAM_CACHE_PRIMARY_KEY")
    matched = environment.get("AL_IAM_CACHE_MATCHED_KEY")
    system, architecture = environment.get("RUNNER_OS"), environment.get("RUNNER_ARCH")
    require(outcome in {"success", "failure"} and isinstance(primary, str) and isinstance(matched, str),
            "cache_migration_environment_refused")
    require(system in {"Linux", "Windows", "macOS"} and architecture in {"X86", "X64", "ARM", "ARM64"},
            "cache_migration_environment_refused")
    require(re.fullmatch(r"iam-public-inputs-v1-" + re.escape(system) + "-" + re.escape(architecture) +
                         r"-[a-f0-9]{64}", primary) is not None and primary != BASELINE_CACHE_KEY,
            "cache_migration_key_refused")
    if matched == "":
        disposition = "cold_miss"
    elif matched == primary:
        disposition = "current_exact"
    elif matched == BASELINE_CACHE_KEY:
        require((system, architecture) == ("Linux", "X64") and baseline_compatible(root),
                "cache_migration_baseline_refused")
        disposition = "baseline_exact"
    else:
        raise MigrationRefused("cache_migration_key_refused")
    if outcome == "failure":
        discard_failed_restore(environment)
        return "failed_restore_discarded"
    return disposition


def diagnostic(status: str, **values) -> dict:
    return {"contract": CONTRACT, "status": status, **values,
            "inputVerificationRequired": True, "actualBuildAccepted": False, "liveChanges": False}


def main(arguments=None, environment=None) -> int:
    arguments = sys.argv[1:] if arguments is None else arguments
    environment = os.environ if environment is None else environment
    try:
        require(arguments in (["baseline"], ["restore"]), "cache_migration_arguments_refused")
        if arguments == ["baseline"]:
            print("baseline_cache_compatible=" + str(baseline_compatible()).lower())
            return 0
        disposition = validate_restore(environment)
        print(json.dumps(diagnostic("checked", cacheDisposition=disposition), sort_keys=True))
        return 0
    except Exception as error:
        category = str(error) if isinstance(error, MigrationRefused) and str(error) in ERRORS else "cache_migration_environment_refused"
        print(json.dumps(diagnostic("failed", failure={"category": category}), sort_keys=True))
        print(category, file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

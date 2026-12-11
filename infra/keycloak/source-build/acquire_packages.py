#!/usr/bin/env python3
"""Acquire only the unchanged, locked public IAM .deb inputs before Docker runs.

Each attempt is a separate process with a hard parent deadline. Wrong bytes
never enter the cache or published BuildKit context. No package is unpacked or
executed here, and no alternate URL, checksum or TLS policy is selected.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor, as_completed
import ctypes
import errno
import hashlib
import importlib.util
import os
from pathlib import Path
import signal
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from prepare import ROOT, require_outside_repo

ORIGIN = "https://snapshot.ubuntu.com/ubuntu/20261211T000000Z/"
BUILDER_ORIGIN = "https://snapshot.ubuntu.com/ubuntu/20261128T000000Z/"
BUILDER_ICU = {
    "role": "builder", "filename": "libicu78_78.2-2ubuntu1_amd64.deb",
    "url": BUILDER_ORIGIN + "pool/main/i/icu/libicu78_78.2-2ubuntu1_amd64.deb",
    "sha256": "c8b97930f9e365d6d00978144b468ac8397ef07d2fb2c453869f05fc3a98c4ca",
    "bytes": 11456466,
}
WORKERS = 3
ATTEMPTS = 5
ATTEMPT_SECONDS = 40
BUNDLE_SECONDS = 480
MAX_BUNDLE_BYTES = 64 * 1024 * 1024
_ERRORS = {"invalid_input": 2, "redirect_refused": 3, "http_status_refused": 4,
           "response_length_mismatch": 5, "response_too_large": 6,
           "downloaded_size_mismatch": 7, "downloaded_hash_mismatch": 8,
           "transport_unavailable": 9, "partial_file_refused": 10,
           "http_401_refused": 11, "http_403_refused": 12, "http_404_refused": 13,
           "http_429_unavailable": 14, "http_500_unavailable": 15,
           "http_502_unavailable": 16, "http_503_unavailable": 17, "http_504_unavailable": 18}
_HTTP_ERRORS = {status: 'http_' + str(status) + ('_unavailable' if status in {429, 500, 502, 503, 504} else '_refused')
                for status in [401, 403, 404, 429, 500, 502, 503, 504]}
_RETRYABLE = {4, 5, 7, 8, 9, 14, 15, 16, 17, 18}


class AcquisitionRefused(ValueError):
    pass


class PackageAcquisitionFailure(AcquisitionRefused):
    def __init__(self, filename: str, reason: str):
        super().__init__("package_input_refused")
        self.filename = filename
        self.reason = reason if reason in set(_ERRORS) | {
            "cached_input_refused", "cached_input_size_mismatch", "cached_input_hash_mismatch",
            "package_attempt_deadline", "package_worker_failed", "package_bundle_deadline",
            "package_bundle_cancelled"} else "package_acquisition_failed"


def require(condition, reason):
    if not condition:
        raise AcquisitionRefused(reason)


def locked_artifacts() -> list[dict]:
    spec = importlib.util.spec_from_file_location("accesslobby_runtime_lock", ROOT / "infra/keycloak/runtime/verify_lock.py")
    lock_module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(lock_module)
    _, lock = lock_module.verify_local(ROOT / "infra/keycloak/runtime")
    artifacts = [{"role": "runtime", "filename": lock_module.package_filename(p),
                  "url": lock["uri"] + p["debPath"], "sha256": p["debSha256"], "bytes": p["debBytes"]}
                 for p in lock["packages"]] + [dict(BUILDER_ICU)]
    require(len(artifacts) == len({p["filename"] for p in artifacts}) == 118, "invalid_input")
    require(sum(p["bytes"] for p in artifacts) <= MAX_BUNDLE_BYTES, "invalid_input")
    for pin in artifacts:
        target = urlsplit(pin["url"])
        origin = BUILDER_ORIGIN if pin["role"] == "builder" else ORIGIN
        require(target.scheme == "https" and target.hostname == "snapshot.ubuntu.com"
                and target.port is None and target.username is None and target.password is None
                and not target.query and not target.fragment
                and pin["url"].startswith(origin + "pool/main/")
                and Path(target.path).name == pin["filename"], "invalid_input")
    return artifacts


def safe_directory(path: Path) -> Path:
    path = path.absolute()
    require(not any(p.is_symlink() for p in (path, *path.parents)), "input_directory_symlink_refused")
    path = require_outside_repo(path)
    path.mkdir(parents=True, mode=0o700, exist_ok=True)
    info = path.lstat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_mode & 0o022 == 0, "input_directory_refused")
    return path


def check_budget(deadline: float, cancelled: threading.Event) -> None:
    require(not cancelled.is_set(), "package_bundle_cancelled")
    require(time.monotonic() < deadline, "package_bundle_deadline")


def verify_file(path: Path, pin: dict, deadline=None, cancelled=None) -> None:
    try:
        descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY)
    except OSError as error:
        raise AcquisitionRefused("cached_input_refused") from error
    with os.fdopen(descriptor, "rb") as source:
        info = os.fstat(source.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_size == pin["bytes"], "cached_input_size_mismatch")
        digest, size = hashlib.sha256(), 0
        while chunk := source.read(min(65536, pin["bytes"] + 1 - size)):
            if deadline is not None:
                check_budget(deadline, cancelled)
            size += len(chunk)
            require(size <= pin["bytes"], "cached_input_size_mismatch")
            digest.update(chunk)
        require(size == pin["bytes"], "cached_input_size_mismatch")
        require(digest.hexdigest() == pin["sha256"], "cached_input_hash_mismatch")
        if deadline is not None:
            check_budget(deadline, cancelled)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, fp, code, msg, headers, newurl):
        raise AcquisitionRefused("redirect_refused")


def download_once(pin: dict, partial: Path, opener=None) -> None:
    """Worker body. The parent, not a socket timeout, enforces the wall bound."""
    descriptor = os.open(partial, os.O_WRONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY)
    info = os.fstat(descriptor)
    if not (stat.S_ISREG(info.st_mode) and info.st_uid == os.geteuid()
            and info.st_nlink == 1 and info.st_size == 0 and info.st_mode & 0o777 == 0o600):
        os.close(descriptor)
        raise AcquisitionRefused("partial_file_refused")
    # Default HTTPSHandler validates certificates; existing runner proxy routing
    # is preserved. Proxy URLs, credentials, response bodies and headers are not logged.
    opener = opener or urllib.request.build_opener(NoRedirect())
    request = urllib.request.Request(pin["url"], headers={"Accept-Encoding": "identity"})
    try:
        with os.fdopen(descriptor, "wb") as output:
            with opener.open(request, timeout=ATTEMPT_SECONDS) as response:
                require(response.status == 200, _HTTP_ERRORS.get(response.status, "http_status_refused"))
                require(response.geturl() == pin["url"], "http_status_refused")
                length = response.headers.get("Content-Length")
                require(length is None or (length.isdecimal() and int(length) == pin["bytes"]), "response_length_mismatch")
                require(response.headers.get("Content-Encoding", "identity").lower() == "identity", "invalid_input")
                digest, size = hashlib.sha256(), 0
                reader = getattr(response, "read1", response.read)
                while chunk := reader(min(65536, pin["bytes"] + 1 - size)):
                    size += len(chunk)
                    require(size <= pin["bytes"], "response_too_large")
                    digest.update(chunk)
                    output.write(chunk)
                require(size == pin["bytes"], "downloaded_size_mismatch")
                require(digest.hexdigest() == pin["sha256"], "downloaded_hash_mismatch")
            output.flush()
            os.fsync(output.fileno())
    except urllib.error.HTTPError as error:
        error.close()
        raise AcquisitionRefused(_HTTP_ERRORS.get(error.code, "http_status_refused")) from error
    except AcquisitionRefused:
        raise
    except (OSError, ValueError) as error:
        raise AcquisitionRefused("transport_unavailable") from error


def _stop(process):
    if process.poll() is None:
        try:
            os.killpg(process.pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
        try:
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            process.wait(timeout=2)


def run_worker(index: int, partial: Path, deadline: float, cancelled: threading.Event,
               command=None) -> int:
    require(not cancelled.is_set(), "package_bundle_cancelled")
    if time.monotonic() >= deadline:
        return 124
    command = command or [sys.executable, str(Path(__file__).resolve()), "--worker", str(index), "--partial", str(partial)]
    attempt_deadline = min(deadline, time.monotonic() + ATTEMPT_SECONDS)
    process = subprocess.Popen(command, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                               stderr=subprocess.DEVNULL, start_new_session=True)
    try:
        while process.poll() is None:
            if cancelled.is_set():
                raise AcquisitionRefused("package_bundle_cancelled")
            remaining = attempt_deadline - time.monotonic()
            if remaining <= 0:
                return 124
            try:
                process.wait(timeout=min(0.25, remaining))
            except subprocess.TimeoutExpired:
                pass
        require(not cancelled.is_set(), "package_bundle_cancelled")
        return 124 if time.monotonic() >= attempt_deadline else process.returncode
    finally:
        _stop(process)


def acquire_one(index: int, pin: dict, cache: Path, deadline: float, cancelled: threading.Event,
                worker=run_worker) -> dict:
    check_budget(deadline, cancelled)
    target = cache / pin["filename"]
    if target.exists() or target.is_symlink():
        verify_file(target, pin, deadline, cancelled)
        return {**pin, "cacheHit": True, "attempts": 0}
    for attempt in range(1, ATTEMPTS + 1):
        check_budget(deadline, cancelled)
        descriptor, name = tempfile.mkstemp(prefix="." + pin["filename"] + ".", suffix=".partial", dir=cache)
        partial = Path(name)
        os.close(descriptor)
        try:
            code = worker(index, partial, deadline, cancelled)
            check_budget(deadline, cancelled)
            if code == 0:
                verify_file(partial, pin, deadline, cancelled)
                # Atomic no-replace publication; an unrelated/bad existing cache
                # entry is preserved and refused instead of overwritten.
                try:
                    os.link(partial, target, follow_symlinks=False)
                except FileExistsError:
                    verify_file(target, pin, deadline, cancelled)
                verify_file(target, pin, deadline, cancelled)
                return {**pin, "cacheHit": False, "attempts": attempt}
            reason = next((name for name, value in _ERRORS.items() if value == code),
                          "package_attempt_deadline" if code == 124 else "package_worker_failed")
            require(code in _RETRYABLE | {124} and attempt < ATTEMPTS, reason)
        finally:
            partial.unlink(missing_ok=True)
        require(not cancelled.wait(min(attempt, max(0, deadline - time.monotonic()))), "package_bundle_cancelled")
    raise AcquisitionRefused("package_acquisition_failed")


def acquire_all(cache: Path, artifacts=None) -> list[dict]:
    artifacts = locked_artifacts() if artifacts is None else artifacts
    cache = safe_directory(cache)
    deadline, cancelled = time.monotonic() + BUNDLE_SECONDS, threading.Event()
    receipts = {}
    with ThreadPoolExecutor(max_workers=WORKERS) as executor:
        futures = {executor.submit(acquire_one, index, pin, cache, deadline, cancelled): index
                   for index, pin in enumerate(artifacts)}
        try:
            for future in as_completed(futures):
                index = futures[future]
                try:
                    receipts[index] = future.result()
                except AcquisitionRefused as error:
                    raise PackageAcquisitionFailure(artifacts[index]["filename"], str(error)) from error
        except BaseException:
            cancelled.set()
            for future in futures:
                future.cancel()
            raise
    return [receipts[index] for index in range(len(artifacts))]


def copy_verified(source: Path, destination: Path, pin: dict) -> None:
    descriptor = os.open(source, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_NOCTTY)
    with os.fdopen(descriptor, "rb") as incoming:
        info = os.fstat(incoming.fileno())
        require(stat.S_ISREG(info.st_mode), "cached_input_refused")
        require(info.st_size == pin["bytes"], "cached_input_size_mismatch")
        digest, size = hashlib.sha256(), 0
        with destination.open("xb") as output:
            while chunk := incoming.read(min(65536, pin["bytes"] + 1 - size)):
                size += len(chunk)
                require(size <= pin["bytes"], "cached_input_size_mismatch")
                digest.update(chunk)
                output.write(chunk)
            require(size == pin["bytes"] and digest.hexdigest() == pin["sha256"], "cached_input_hash_mismatch")
            output.flush()
            os.fsync(output.fileno())


def publish_directory(staging: Path, destination: Path) -> None:
    """Linux atomic no-replace rename: no partially prepared context is visible."""
    rename = getattr(ctypes.CDLL(None, use_errno=True), "renameat2", None)
    require(rename is not None, "atomic_publish_unavailable")
    rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
    rename.restype = ctypes.c_int
    if rename(-100, os.fsencode(staging), -100, os.fsencode(destination), 1) != 0:
        code = ctypes.get_errno()
        if code == errno.EEXIST:
            raise AcquisitionRefused("fresh_output_directory_required")
        raise AcquisitionRefused("atomic_context_publish_failed")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--worker", type=int, required=True)
    parser.add_argument("--partial", type=Path, required=True)
    args = parser.parse_args()
    try:
        pins = locked_artifacts()
        require(0 <= args.worker < len(pins), "invalid_input")
        partial = args.partial.absolute()
        safe_directory(partial.parent)
        require(partial.name.startswith("." + pins[args.worker]["filename"] + ".")
                and partial.name.endswith(".partial"), "partial_file_refused")
        download_once(pins[args.worker], partial)
    except AcquisitionRefused as error:
        raise SystemExit(_ERRORS.get(str(error), 99))
    except Exception:
        raise SystemExit(99)


if __name__ == "__main__":
    main()

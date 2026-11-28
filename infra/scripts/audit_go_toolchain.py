#!/usr/bin/env python3
"""Explicit verified official Go compiler for disposable image-audit CI only.

Default installs the one pinned archive; --verify rechecks the owned compiler;
--cleanup removes only the recorded owned tree. No arbitrary options, implicit
Go toolchain downloads, system installation, credentials or scanner execution.
"""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import platform
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import time
import urllib.error
import urllib.request

if __package__:
    from . import container_image_audit as guard
else:
    import container_image_audit as guard

MANIFEST_PATH = "infra/toolchains/audit-go-2026-11-28.json"
MANIFEST_SHA256 = "274d7afbcb2ba35ef79fc29154f5ee98bc39d1dd75c7ed21fdcbb4624db66b9f"
TOOL_DIRECTORY = "accesslobby-audit-go"
REPORT_DIRECTORY = "audit-go-toolchain"
MAX_MEMBERS = 100_000
MAX_EXTRACTED_BYTES = 1024 * 1024 * 1024
MAX_MEMBER_BYTES = 128 * 1024 * 1024


def selection(root):
    source = root / MANIFEST_PATH
    guard.require(guard.sha256(source) == MANIFEST_SHA256, "go_selection_manifest_changed")
    value = guard.read_json(source)
    compiler, scanner = value.get("go"), value.get("scanner")
    guard.require(value.get("contract") == "accesslobby.audit-go-selection.v1" and isinstance(compiler, dict)
        and compiler == {"version": "go1.27.4", "releasedAt": "2026-11-10", "stable": True,
            "os": "linux", "arch": "amd64", "filename": "go1.27.4.linux-amd64.tar.gz",
            "url": "https://dl.google.com/go/go1.27.4.linux-amd64.tar.gz", "size": 70680823,
            "sha256": "7226736c2339719cda28fbf3a54d71aa63bcefe376e98cef00034268dab24840"}
        and isinstance(scanner, dict) and scanner.get("commit") == guard.SCANNER_COMMIT
        and scanner.get("goModSha256") == guard.SCANNER_GO_MOD_SHA256
        and scanner.get("minimumGo") == "1.27.0" and scanner.get("toolchainDirective") is None,
        "go_selection_manifest_invalid")
    return value


def profile(env, root):
    runner_temp = guard.ci_profile(env, root)
    guard.require(env.get("RUNNER_ARCH") == "X64" and sys.platform == "linux"
        and platform.machine().lower() in {"x86_64", "amd64"}, "go_ci_platform_unsupported")
    guard.require(not any(ord(char) < 32 or ord(char) == 127 for char in str(runner_temp)),
                  "go_temporary_boundary_invalid")
    guard.require(all(re.fullmatch(r"[1-9][0-9]{0,15}", env.get(name, "")) is not None
                      for name in ("GITHUB_RUN_ID", "GITHUB_RUN_ATTEMPT")), "go_ci_run_identity_invalid")
    return runner_temp


def identity(path):
    info = path.lstat()
    guard.require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid()
        and not info.st_mode & 0o077 and path.resolve() == path, "go_owned_directory_invalid")
    return {"device": info.st_dev, "inode": info.st_ino, "uid": info.st_uid}


def write_json(path, value, *, exclusive=False):
    if not exclusive:
        guard.regular(path)
    flags = os.O_WRONLY | os.O_NOFOLLOW | (os.O_CREAT | os.O_EXCL if exclusive else os.O_TRUNC)
    descriptor = os.open(path, flags, 0o600)
    with os.fdopen(descriptor, "w") as output:
        json.dump(value, output, indent=2, sort_keys=True, allow_nan=False)
        output.write("\n")


def artifact(root, value):
    for folder in (root / "artifacts", root / "artifacts" / REPORT_DIRECTORY):
        folder.mkdir(mode=0o700, exist_ok=True)
        guard.require(folder.is_dir() and folder.resolve() == folder, "go_artifact_boundary_invalid")
    path = root / "artifacts" / REPORT_DIRECTORY / "report.json"
    write_json(path, value, exclusive=not path.exists())


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def download(compiler, destination):
    """No credentials/proxies/redirects; exact stream size/hash before extraction."""
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    request = urllib.request.Request(compiler["url"], headers={"User-Agent": "accesslobby-audit-go", "Accept": "application/octet-stream"})
    started, size, result = time.monotonic(), 0, hashlib.sha256()
    try:
        with opener.open(request, timeout=30) as response:
            guard.require(response.status == 200, "go_archive_download_failed")
            length = response.headers.get("Content-Length")
            guard.require(length is None or length == str(compiler["size"]), "go_archive_size_mismatch")
            descriptor = os.open(destination, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(descriptor, "wb") as output:
                for chunk in iter(lambda: response.read(1024 * 1024), b""):
                    size += len(chunk)
                    guard.require(size <= compiler["size"], "go_archive_size_mismatch")
                    guard.require(time.monotonic() - started <= 180, "go_archive_download_timeout")
                    result.update(chunk)
                    output.write(chunk)
    except urllib.error.HTTPError as error:
        error.close()
        raise guard.Refusal("go_archive_download_failed") from None
    except (OSError, urllib.error.URLError):
        raise guard.Refusal("go_archive_download_failed") from None
    guard.require(size == compiler["size"], "go_archive_size_mismatch")
    guard.require(result.hexdigest() == compiler["sha256"], "go_archive_checksum_mismatch")


def extract(archive, tool, compiler):
    # Verify again at the extraction boundary. A checksum mismatch never reaches tar.
    guard.require(guard.regular(archive).st_size == compiler["size"], "go_archive_size_mismatch")
    guard.require(guard.sha256(archive) == compiler["sha256"], "go_archive_checksum_mismatch")
    with tarfile.open(archive, "r:gz") as source:
        members, names, expanded = [], set(), 0
        for member in source:
            name = member.name.rstrip("/")
            parts = PurePosixPath(name).parts
            guard.require(name and len(name) <= 512 and not member.name.startswith("/") and "\\" not in name
                and "\0" not in name and parts[0] == "go" and all(part not in {".", ".."} for part in name.split("/"))
                and name not in names and (member.isdir() or member.isreg())
                and (name != "go" or member.isdir()) and not member.issym() and not member.islnk()
                and 0 <= member.size <= MAX_MEMBER_BYTES, "go_archive_layout_invalid")
            names.add(name); members.append(member); expanded += member.size
            guard.require(len(members) <= MAX_MEMBERS and expanded <= MAX_EXTRACTED_BYTES, "go_archive_expansion_exceeded")
        guard.require({"go/VERSION", "go/bin/go"} <= names, "go_archive_layout_invalid")
        for member in members:
            target = tool.joinpath(*PurePosixPath(member.name.rstrip("/")).parts)
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            if member.isdir():
                target.mkdir(exist_ok=True, mode=0o700)
                continue
            incoming = source.extractfile(member)
            guard.require(incoming is not None, "go_archive_layout_invalid")
            descriptor = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                                 0o700 if member.mode & 0o111 else 0o600)
            copied = 0
            with incoming, os.fdopen(descriptor, "wb") as output:
                for chunk in iter(lambda: incoming.read(1024 * 1024), b""):
                    copied += len(chunk)
                    guard.require(copied <= member.size, "go_archive_layout_invalid")
                    output.write(chunk)
            guard.require(copied == member.size, "go_archive_layout_invalid")
    version_path = tool / "go/VERSION"
    guard.require(guard.regular(version_path).st_size <= 256
        and version_path.read_text().splitlines()[0] == compiler["version"], "go_archive_version_invalid")
    guard.regular(tool / "go/bin/go", executable=True)


def execute_go(tool, arguments):
    compiler = tool / "go/bin/go"
    for name in ("check-cache", "check-gopath", "check-modules"):
        (tool / name).mkdir(mode=0o700, exist_ok=True)
    env = {"PATH": str(tool / "go/bin") + ":/usr/bin:/bin", "LANG": "C.UTF-8",
        "GOTOOLCHAIN": "local", "GOWORK": "off", "GOENV": "off", "GOROOT": str(tool / "go"),
        "GOCACHE": str(tool / "check-cache"), "GOPATH": str(tool / "check-gopath"),
        "GOMODCACHE": str(tool / "check-modules")}
    try:
        result = subprocess.run([str(compiler), *arguments], cwd=tool, env=env,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30, check=True)
    except (OSError, subprocess.SubprocessError):
        raise guard.Refusal("go_compiler_verification_failed") from None
    guard.require(len(result.stdout) <= 8192 and result.stderr == b"", "go_compiler_output_invalid")
    return result.stdout


def verified_compiler(tool, compiler):
    version = execute_go(tool, ["version"])
    guard.require(version == ("go version " + compiler["version"] + " linux/amd64\n").encode(), "go_compiler_version_mismatch")
    goroot = execute_go(tool, ["env", "GOROOT"])
    guard.require(goroot == (str(tool / "go") + "\n").encode(), "go_compiler_root_mismatch")
    return version.decode("ascii").strip()


def command_file(env, name, runner_temp, contents):
    path = Path(env.get(name, ""))
    guard.require(path.is_absolute() and path.is_relative_to(runner_temp) and path.resolve() == path,
                  "go_runner_command_file_invalid")
    guard.regular(path)
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_NOFOLLOW)
    with os.fdopen(descriptor, "w") as output:
        output.write(contents)


def owner(tool, compiler):
    guard.require(guard.regular(tool / "owner.json").st_size <= 4096, "go_ownership_marker_invalid")
    marker = guard.read_json(tool / "owner.json")
    guard.require(isinstance(marker, dict) and marker.get("contract") == "accesslobby.audit-go-owner.v1"
        and marker.get("identity") == identity(tool) and marker.get("version") == compiler["version"]
        and marker.get("archiveSha256") == compiler["sha256"], "go_ownership_marker_invalid")
    return marker


def remove_owned(tool, expected):
    guard.require(identity(tool) == expected, "go_owned_directory_changed")
    shutil.rmtree(tool)
    guard.require(not tool.exists(), "go_cleanup_failed")


def install(root, env, runner_temp, manifest):
    compiler, tool = manifest["go"], runner_temp / TOOL_DIRECTORY
    guard.require(not tool.exists() and not tool.is_symlink(), "go_owned_directory_exists")
    tool.mkdir(mode=0o700)
    owned = identity(tool)
    marker = {"contract": "accesslobby.audit-go-owner.v1", "identity": owned, "version": compiler["version"],
              "archiveSha256": compiler["sha256"], "compilerBinarySha256": None}
    report = {"contract": "accesslobby.audit-go-toolchain.v1", "result": "FAIL", "startedAt": guard.utcnow().isoformat(),
        "helperSha256": guard.sha256(Path(__file__).resolve()), "workflowContextSha": env["GITHUB_SHA"],
        "workflowRunId": int(env["GITHUB_RUN_ID"]), "workflowRunAttempt": int(env["GITHUB_RUN_ATTEMPT"]),
        "selectionManifestSha256": MANIFEST_SHA256, "archiveUrl": compiler["url"], "archiveSha256": compiler["sha256"],
        "archiveBytes": compiler["size"], "scannerCommit": manifest["scanner"]["commit"],
        "minimumGo": manifest["scanner"]["minimumGo"], "compilerPathRole": "RUNNER_TEMP/" + TOOL_DIRECTORY + "/go/bin/go",
        "toolchainSelection": "local", "workspaceSelection": "off", "goEnvSelection": "off", "cleanupObserved": False}
    phase = "owner_record"
    try:
        write_json(tool / "owner.json", marker, exclusive=True)
        phase = "download"
        archive = tool / "verified-go.tar.gz"
        download(compiler, archive)
        phase = "verified_extraction"
        extract(archive, tool, compiler)
        archive.unlink()
        phase = "compiler_verification"
        binary = tool / "go/bin/go"
        guard.require(binary.resolve() == binary, "go_compiler_boundary_invalid")
        binary_hash = guard.sha256(binary)
        version = verified_compiler(tool, compiler)
        marker["compilerBinarySha256"] = binary_hash
        write_json(tool / "owner.json", marker)
        phase = "job_path_binding"
        command_file(env, "GITHUB_ENV", runner_temp, "\n".join([
            "ACCESSLOBBY_AUDIT_GO=" + str(binary), "ACCESSLOBBY_AUDIT_GO_SHA256=" + binary_hash,
            "GOROOT=" + str(tool / "go"), "GOTOOLCHAIN=local", "GOWORK=off", "GOENV=off", ""]))
        command_file(env, "GITHUB_PATH", runner_temp, str(tool / "go/bin") + "\n")
        report.update({"result": "INSTALLED", "compilerVersion": version, "compilerBinarySha256": binary_hash,
            "canonicalCompilerBound": True, "gorootCanonicalMatches": True, "jobPathPublished": True})
        artifact(root, report)
        return version
    except Exception:
        report["failureStage"] = phase
        try:
            remove_owned(tool, owned)
            report["cleanupObserved"] = True
        except Exception:
            report["cleanupObserved"] = False
        artifact(root, report)
        raise


def verify(root, env, runner_temp, manifest):
    tool, compiler = runner_temp / TOOL_DIRECTORY, manifest["go"]
    marker = owner(tool, compiler)
    binary = tool / "go/bin/go"
    guard.require(binary.resolve() == binary and guard.sha256(binary) == marker.get("compilerBinarySha256")
        == env.get("ACCESSLOBBY_AUDIT_GO_SHA256") and env.get("ACCESSLOBBY_AUDIT_GO") == str(binary)
        and env.get("GOROOT") == str(tool / "go") and env.get("PATH", "").split(os.pathsep)[0] == str(tool / "go/bin"),
        "go_compiler_binding_changed")
    version = verified_compiler(tool, compiler)
    return version


def cleanup(root, runner_temp, manifest):
    tool = runner_temp / TOOL_DIRECTORY
    if tool.exists() or tool.is_symlink():
        marker = owner(tool, manifest["go"])
        remove_owned(tool, marker["identity"])
    path = root / "artifacts" / REPORT_DIRECTORY / "report.json"
    if path.exists():
        report = guard.read_json(path)
        guard.require(report.get("contract") == "accesslobby.audit-go-toolchain.v1"
            and report.get("selectionManifestSha256") == MANIFEST_SHA256, "go_artifact_boundary_invalid")
        report["cleanupObserved"] = True
        report["cleanupAt"] = guard.utcnow().isoformat()
        artifact(root, report)


def main():
    try:
        guard.require(sys.argv[1:] in ([], ["--verify"], ["--cleanup"]), "arguments_not_allowed")
        root = Path(__file__).resolve().parents[2]
        runner_temp = profile(os.environ, root)
        manifest = selection(root)
        if sys.argv[1:] == ["--cleanup"]:
            cleanup(root, runner_temp, manifest)
            print(json.dumps({"contract": "accesslobby.audit-go-result.v1", "result": "owned_toolchain_removed"}))
        else:
            version = verify(root, os.environ, runner_temp, manifest) if sys.argv[1:] else install(root, os.environ, runner_temp, manifest)
            print(version)  # Exact validated version, no raw command/error/environment output.
        return 0
    except guard.Refusal as error:
        reason = error.args[0]
    except Exception:
        reason = "go_setup_internal_failure"
    print(json.dumps({"contract": "accesslobby.audit-go-result.v1", "result": "FAIL", "reason": reason}))
    return 1


if __name__ == "__main__":
    sys.exit(main())

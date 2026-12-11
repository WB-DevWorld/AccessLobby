#!/usr/bin/env python3
"""Check committed runtime inputs, optionally replaying primary vendor signatures."""

from __future__ import annotations

import argparse
import hashlib
import json
import lzma
from pathlib import Path, PurePosixPath
import re
import subprocess
import tempfile
import urllib.request


class LockRefused(ValueError):
    pass


def require(condition: bool, reason: str) -> None:
    if not condition:
        raise LockRefused(reason)


def package_filename(package: dict) -> str:
    path = PurePosixPath(package["debPath"])
    require(not path.is_absolute() and ".." not in path.parts and str(path).startswith("pool/main/"), "package_path_invalid")
    require(re.fullmatch(r"[A-Za-z0-9_.+~:%/-]+", str(path)) is not None, "package_path_invalid")
    require(path.name.endswith(".deb"), "package_filename_invalid")
    require(re.fullmatch(r"[0-9a-f]{64}", package["debSha256"]) is not None, "package_checksum_invalid")
    require(type(package["debBytes"]) is int and 0 < package["debBytes"] < 50_000_000, "package_size_invalid")
    require(package["arch"] in ("amd64", "all"), "package_architecture_invalid")
    return path.name


def generated_package_stage(lock: dict) -> str:
    lines = ["# Verified Canonical snapshot inputs; generated from packages.lock.json.",
             "# Downloaded and hash-checked before context publication; checked again before installation.",
             "FROM scratch AS runtime_os_packages"]
    for package in lock["packages"]:
        package_filename(package)
    lines.append("COPY --from=source_build_inputs runtime-debs/ /debs/")
    return "\n".join(lines) + "\n"


def verify_local(directory: Path) -> tuple[dict, dict]:
    inputs = json.loads((directory / "runtime-inputs.json").read_text())
    lock_bytes = (directory / "packages.lock.json").read_bytes()
    lock = json.loads(lock_bytes)
    require(inputs["contract"] == "accesslobby.owned-iam-runtime.v1", "input_contract_invalid")
    require(hashlib.sha256(lock_bytes).hexdigest() == inputs["operatingSystem"]["packagesLockSha256"], "package_lock_hash_mismatch")
    require(lock["snapshot"] == "20261211T000000Z"
            and lock["uri"] == "https://snapshot.ubuntu.com/ubuntu/20261211T000000Z/", "snapshot_origin_mismatch")
    require(all(lock[field] == inputs["operatingSystem"][field] for field in ("snapshot", "uri", "repositories")),
            "repository_evidence_mismatch")
    require([repo["suite"] for repo in lock["repositories"]] == ["noble", "noble-updates", "noble-security"],
            "repository_set_mismatch")
    require(lock["architecture"] == inputs["architecture"] == "amd64", "runtime_architecture_mismatch")
    packages = lock["packages"]
    names = [package["name"] for package in packages]
    require(len(packages) == lock["finalPackageCount"] == inputs["operatingSystem"]["packageCount"] == 117, "package_count_mismatch")
    require(names == sorted(set(names)), "package_names_not_unique_sorted")
    require(not any(re.match(r"^(libsqlite3|sqlite3|libnss3|gnupg|gpg|curl|wget|python3|binutils)(-|$)", name)
                    or re.fullmatch(r"gcc(-[0-9]+)?", name) for name in names), "unselected_package_present")
    expected = "".join("\t".join((package["name"], package["version"], package["arch"])) + "\n" for package in packages)
    require((directory / "expected-packages.tsv").read_text() == expected, "expected_inventory_mismatch")
    require((directory / "runtime-packages.txt").read_text() == "".join(package["name"] + "=" + package["version"] + "\n" for package in packages), "package_version_pins_mismatch")
    checksums = "".join(package["debSha256"] + "  " + package_filename(package) + "\n" for package in packages)
    require((directory / "deb-files.sha256").read_text() == checksums, "deb_checksum_file_mismatch")
    require((directory / "packages.Dockerfile").read_text() == generated_package_stage(lock), "package_docker_inputs_mismatch")
    return inputs, lock


def _download(url: str, expected_hash: str, expected_bytes: int | None = None) -> bytes:
    with urllib.request.urlopen(url, timeout=25) as response:
        data = response.read(10_000_001)
    require(len(data) <= 10_000_000, "vendor_metadata_size_budget_exceeded")
    require(expected_bytes is None or len(data) == expected_bytes, "vendor_metadata_size_mismatch")
    require(hashlib.sha256(data).hexdigest() == expected_hash, "vendor_metadata_checksum_mismatch")
    return data


def verify_vendor(inputs: dict, lock: dict, keyring: Path) -> None:
    require(hashlib.sha256(keyring.read_bytes()).hexdigest() == inputs["base"]["archiveKeyringSha256"], "vendor_keyring_checksum_mismatch")
    metadata: dict[tuple[str, str], list[dict]] = {}
    with tempfile.TemporaryDirectory(prefix="accesslobby-vendor-lock-") as temporary:
        home = Path(temporary)
        home.chmod(0o700)
        for repository in lock["repositories"]:
            expected_url = lock["uri"] + "dists/" + repository["suite"] + "/InRelease"
            require(repository["suite"] in ("noble", "noble-updates", "noble-security") and repository["url"] == expected_url, "vendor_repository_invalid")
            release = _download(expected_url, repository["inReleaseSha256"])
            signed = home / "InRelease"
            signed.write_bytes(release)
            process = subprocess.run(["gpg", "--no-options", "--batch", "--homedir", str(home), "--no-default-keyring",
                                      "--keyring", str(keyring.resolve()), "--status-fd", "1", "--verify", str(signed)],
                                     capture_output=True, text=True, timeout=30)
            fingerprints = sorted(line.split()[2] for line in process.stdout.splitlines() if line.startswith("[GNUPG:] VALIDSIG "))
            require(process.returncode == 0 and fingerprints == sorted(repository["signatureFingerprints"]), "vendor_signature_verification_failed")
            section = release.decode().split("SHA256:\n", 1)[1].split("\nSHA512:", 1)[0]
            rows = [line.split() for line in section.splitlines() if len(line.split()) == 3 and line.split()[2] == "main/binary-amd64/Packages.xz"]
            require(len(rows) == 1 and rows[0][:2] == [repository["packagesSha256"], str(repository["packagesBytes"])], "signed_package_index_mismatch")
            compressed = _download(lock["uri"] + "dists/" + repository["suite"] + "/main/binary-amd64/Packages.xz",
                                   repository["packagesSha256"], repository["packagesBytes"])
            plain = lzma.decompress(compressed)
            require(hashlib.sha256(plain).hexdigest() == repository["plainPackagesSha256"], "package_index_plaintext_mismatch")
            for record in plain.decode().split("\n\n"):
                fields = {}
                for line in record.splitlines():
                    if line and not line.startswith(" ") and ": " in line:
                        name, value = line.split(": ", 1)
                        fields[name] = value
                if "Package" in fields and "Version" in fields:
                    metadata.setdefault((fields["Package"], fields["Version"]), []).append(fields)
    for package in lock["packages"]:
        records = metadata.get((package["name"], package["version"]), [])
        require(bool(records), "locked_package_missing_from_signed_metadata")
        for record in records:
            require(record["Architecture"] == package["arch"] and record["Filename"] == package["debPath"]
                    and record["SHA256"] == package["debSha256"] and int(record["Size"]) == package["debBytes"], "locked_package_metadata_mismatch")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--directory", type=Path, default=Path(__file__).parent)
    parser.add_argument("--recheck-vendor", action="store_true")
    parser.add_argument("--ubuntu-keyring", type=Path)
    args = parser.parse_args()
    try:
        inputs, lock = verify_local(args.directory)
        if args.recheck_vendor:
            require(args.ubuntu_keyring is not None, "verified_ubuntu_keyring_required")
            verify_vendor(inputs, lock, args.ubuntu_keyring)
    except (LockRefused, OSError, KeyError, ValueError, subprocess.SubprocessError) as error:
        raise SystemExit(str(error) if isinstance(error, LockRefused) else "runtime_lock_verification_failed")
    print(json.dumps({"contract": "accesslobby.owned-runtime-input-lock.v1", "localConsistency": True,
                      "primaryVendorSignaturesRechecked": args.recheck_vendor, "packages": len(lock["packages"]),
                      "scope": "input provenance only; no image, vulnerability or deployment acceptance"}, sort_keys=True))


if __name__ == "__main__":
    main()

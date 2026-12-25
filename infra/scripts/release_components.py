#!/usr/bin/env python3
"""List every component inside the five published images of one release (REL-005).

Reads the release identity that staging_candidate.py has already verified, runs the
pinned scanner once for each image digest and writes one CycloneDX file per image.
Hosted CI only. It signs nothing, publishes nothing and changes no image.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
from types import SimpleNamespace

import published_container_image_audit as publication

scanner = publication.scanner
MAX_LIST = 16 * 1024 * 1024  # GitHub signs nothing larger.
# Our own environment never reaches the scanner, except what it needs to read the registry.
PASSED_ON = ("TRIVY_USERNAME", "TRIVY_PASSWORD")


def full_name(component):
    """'@nestjs' + 'core' is '@nestjs/core' for npm; Maven joins its two parts with a colon."""
    group, name = component.get("group"), component["name"]
    if not group:
        return name
    return group + (":" if component.get("purl", "").startswith("pkg:maven/") else "/") + name


def expected(root, role):
    if role == "iam-gateway":
        return {("nginx", None)}
    return scanner.Audit.expected_packages(SimpleNamespace(root=root), role)


def checked(raw, image, wanted):
    """Refuse a list of another image, or one that misses what we know is inside."""
    scanner.require(0 < len(raw) <= MAX_LIST, "component_list_size_invalid")
    value = scanner.parse_json(raw)
    scanner.require(isinstance(value, dict) and value.get("bomFormat") == "CycloneDX"
                    and value.get("serialNumber") and value.get("specVersion"), "component_list_invalid")
    subject = value["metadata"]["component"]
    recorded = {(item["name"], item["value"]) for item in subject["properties"]}
    scanner.require(("aquasecurity:trivy:RepoDigest", image["reference"]) in recorded
                    and ("aquasecurity:trivy:ImageID", image["manifest"]["configDigest"]) in recorded,
                    "component_list_of_another_image")
    components = value["components"]
    systems = [item for item in components if item["type"] == "operating-system"]
    packages = [item for item in components if item["type"] == "library"]
    scanner.require(len(systems) == 1 and packages and all(item.get("version") and item.get("purl")
                    for item in packages), "component_list_incomplete")
    found = {(full_name(item), item["version"]) for item in packages}
    names = {name for name, _ in found}
    scanner.require(all((name, version) in found if version else name in names for name, version in wanted),
                    "component_list_incomplete")
    # No security check runs here, so an empty list of weaknesses would say something we did not test.
    value.pop("vulnerabilities", None)
    return value, len(packages)


def scan(binary, reference, folder):
    output = folder / "list.json"
    environment = {"PATH": "/usr/bin:/bin", "LANG": "C.UTF-8", "HOME": str(folder), "TMPDIR": str(folder),
                   **{name: os.environ[name] for name in PASSED_ON if name in os.environ}}
    try:
        # Its messages can quote registry answers, so only a fixed code leaves this script.
        subprocess.run([str(binary), "--cache-dir", str(folder / "cache"), "image", "--image-src", "remote",
                        "--platform", "linux/amd64", "--pkg-types", "os,library", "--java-db-repository",
                        "ghcr.io/aquasecurity/trivy-java-db:1", "--disable-telemetry", "--skip-version-check",
                        "--timeout", "10m", "--format", "cyclonedx", "--output", str(output), reference],
                       cwd=folder, env=environment, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                       stderr=subprocess.DEVNULL, timeout=660, check=True)
        return output.read_bytes()
    except (OSError, subprocess.SubprocessError):
        raise scanner.Refusal("scanner_failed") from None


def write_lists(identity, binary, output, root, *, read=scan):
    output.mkdir(mode=0o700)
    summary = []
    for image in identity["images"]:
        role = image["role"]
        with tempfile.TemporaryDirectory() as folder:
            value, count = checked(read(binary, image["reference"], Path(folder)), image, expected(root, role))
        (output / (role + ".cdx.json")).write_text(json.dumps(value, separators=(",", ":")) + "\n")
        summary.append((role, image["reference"].split("@")[1], count))
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--identity", type=Path, required=True)
    parser.add_argument("--scanner", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args()
    try:
        summary = write_lists(scanner.read_json(args.identity), args.scanner, args.output,
                              Path(__file__).resolve().parents[2])
    except scanner.Refusal as error:
        raise SystemExit("release_components_refused: " + error.args[0]) from None
    except (OSError, KeyError, TypeError, AttributeError):
        raise SystemExit("release_components_refused") from None
    for role, digest, count in summary:
        print(f"{role}: {count} components in {digest}")
    if "GITHUB_OUTPUT" in os.environ:
        with open(os.environ["GITHUB_OUTPUT"], "a") as stream:
            for role, digest, _ in summary:
                print(role.replace("-", "_") + "=" + digest, file=stream)


if __name__ == "__main__":
    main()

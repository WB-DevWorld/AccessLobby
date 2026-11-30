#!/usr/bin/env python3
"""Emit the public pinned BuildKit inputs and a builder-stage proposal outside Git."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import sys
import tarfile
import tempfile

from prepare import (ROOT, MANIFEST, MAX_ARCHIVE_BYTES, OVERRIDE, cold_build_extensions,
                     fetch_verified, require_outside_repo)
from acquire_packages import (BUILDER_ICU, PackageAcquisitionFailure, acquire_all,
                              copy_verified, publish_directory, safe_directory)


class ArchiveInputFailure(ValueError):
    def __init__(self, stage, error):
        super().__init__('archive_input_refused')
        self.stage = stage
        self.reason = str(error) if isinstance(error, ValueError) and str(error) in {
            'cached_artifact_hash_mismatch', 'downloaded_artifact_hash_mismatch', 'https_source_required',
            'artifact_file_refused', 'artifact_size_refused', 'cached_input_refused',
            'cached_input_size_mismatch', 'cached_input_hash_mismatch'
        } else 'archive_transport_or_integrity_refused'


def fetch_archive(pin, cache, stage):
    try:
        return fetch_verified(pin, cache)
    except Exception as error:
        raise ArchiveInputFailure(stage, error) from error


def snapshot_archive(source, staging, pin, stage):
    """Reopen without following links and bind the exact bytes in our context."""
    destination = staging / pin['filename']
    try:
        info = source.lstat()
        if not stat.S_ISREG(info.st_mode):
            raise ValueError('artifact_file_refused')
        if not 0 < info.st_size <= MAX_ARCHIVE_BYTES:
            raise ValueError('artifact_size_refused')
        copy_verified(source, destination, {**pin, 'bytes': info.st_size})
    except Exception as error:
        raise ArchiveInputFailure(stage, error) from error
    return destination


def emit(cache: Path, output: Path) -> dict:
    cache = safe_directory(cache)
    requested = output.absolute()
    if any(path.is_symlink() for path in (requested, *requested.parents)):
        raise ValueError("input_directory_symlink_refused")
    output = require_outside_repo(requested)
    safe_directory(output.parent)
    if output.exists() or output.is_symlink():
        raise ValueError("fresh_output_directory_required")
    pins = json.loads(MANIFEST.read_text())
    staging = Path(tempfile.mkdtemp(prefix="." + output.name + "-", dir=output.parent))
    try:
        source = fetch_archive(pins["source"], cache, 'source_archive')
        source = snapshot_archive(source, staging, pins["source"], 'source_archive')
        maven = fetch_archive(pins["mavenArchive"], cache, 'maven_archive')
        maven = snapshot_archive(maven, staging, pins["mavenArchive"], 'maven_archive')
        with tarfile.open(source) as archive:
            original = archive.extractfile(pins["source"]["directory"] + "/.mvn/extensions.xml").read()
        cold = cold_build_extensions(original, pins)
        if hashlib.sha256(cold).hexdigest() != pins["coldBuild"]["coldExtensionsSha256"]:
            raise ValueError("cold_extensions_hash_mismatch")
        properties = {
            "source.commit": pins["source"]["commit"],
            "source.filename": pins["source"]["filename"],
            "source.url": pins["source"]["url"],
            "source.sha256": pins["source"]["sha256"],
            "source.directory": pins["source"]["directory"],
            "derivative.version": pins["derivativeVersion"],
            "jdk.version": "21.0.13.1",
            "maven.filename": pins["mavenArchive"]["filename"],
            "maven.url": pins["mavenArchive"]["url"],
            "maven.sha256": pins["mavenArchive"]["sha256"],
            "pom.baseline.sha256": pins["source"]["rootPomSha256"],
            "pom.patched.sha256": pins["source"]["patchedRootPomSha256"],
            "runtime.pom.sha256": pins["source"]["runtimePomSha256"],
            "wrapper.properties.sha256": pins["source"]["wrapperPropertiesSha256"],
            "license.sha256": pins["source"]["licenseSha256"],
            "extensions.upstream.sha256": pins["coldBuild"]["upstreamExtensionsSha256"],
            "extensions.cold.sha256": hashlib.sha256(cold).hexdigest(),
            "dependency.block.sha256": hashlib.sha256(OVERRIDE.encode()).hexdigest(),
            "output.directory": "/out",
        }
        for dependency in pins["runtimeDependencies"] + pins["managedTestDependencies"]:
            _, artifact, version = dependency["coordinate"].split(":")
            properties[artifact + ".version"] = version
            properties[artifact + ".sha256"] = dependency["sha256"]
        for value in properties.values():
            if "\n" in value or "\r" in value or "\\" in value:
                raise ValueError("unexpected_properties_value")
        builder = pins["builder"]["image"]
        if not re.fullmatch(r"docker\.io/library/eclipse-temurin@sha256:[a-f0-9]{64}", builder):
            raise ValueError("immutable_builder_required")
        driver_sha256 = hashlib.sha256(Path(__file__).with_name("BuildSource.java").read_bytes()).hexdigest()
        boundary_sha256 = hashlib.sha256(Path(__file__).with_name("BuildSourceBoundaryChecks.java").read_bytes()).hexdigest()
        packages = acquire_all(cache / "packages")
        if (len(packages) != 118 or sum(p["role"] == "runtime" for p in packages) != 117
                or sum(p["role"] == "builder" for p in packages) != 1):
            raise ValueError("complete_package_bundle_required")
        dockerfile = f'''# Generated proposal. Root integrates final runtime stages separately.
# Build with --platform linux/amd64 --build-context source_build_inputs=ABSOLUTE_INPUT_DIRECTORY
FROM {builder} AS keycloak_source_build
COPY --from=source_build_inputs builder-debs/{BUILDER_ICU['filename']} /tmp/accesslobby-builder-libicu78.deb
RUN test -f /tmp/accesslobby-builder-libicu78.deb && test ! -L /tmp/accesslobby-builder-libicu78.deb \\
    && test "$(wc -c < /tmp/accesslobby-builder-libicu78.deb)" = {BUILDER_ICU['bytes']} \\
    && printf '%s  %s\\n' '{BUILDER_ICU['sha256']}' /tmp/accesslobby-builder-libicu78.deb | sha256sum --strict --check - \\
    && dpkg -i /tmp/accesslobby-builder-libicu78.deb \\
    && test "$(dpkg-query -W -f='${{Version}}' libicu78)" = '78.2-2ubuntu1' \\
    && test "$(dpkg-query -W -f='${{Architecture}}' libicu78)" = 'amd64' \\
    && test "$(dpkg-query -W -f='${{Status}}' libicu78)" = 'install ok installed' \\
    && rm /tmp/accesslobby-builder-libicu78.deb
WORKDIR /build
COPY infra/keycloak/source-build/BuildSource.java infra/keycloak/source-build/BuildSourceBoundaryChecks.java /build/
COPY --from=source_build_inputs build-inputs.properties dependency-management.xml extensions.cold.xml /build/inputs/
COPY --from=source_build_inputs {source.name} /build/work/{source.name}
COPY --from=source_build_inputs {maven.name} /build/work/{maven.name}
RUN printf '%s  %s\\n' '{driver_sha256}' /build/BuildSource.java | sha256sum -c - \\
    && printf '%s  %s\\n' '{boundary_sha256}' /build/BuildSourceBoundaryChecks.java | sha256sum -c - \\
    && javac --release 21 -d /build/guard-classes /build/BuildSource.java /build/BuildSourceBoundaryChecks.java \\
    && java -cp /build/guard-classes BuildSourceBoundaryChecks \\
    && java /build/BuildSource.java /build/inputs/build-inputs.properties /build/work
# Complete verified distribution: /out/keycloak
# Baseline/patched trees, POMs, logs and observed build manifest: /out/source-build-proof
# Final runtime must COPY --from=keycloak_source_build /out/keycloak /opt/keycloak
# Final labels must identify version {pins['derivativeVersion']}, upstream commit and AccessLobby patch provenance.
# Building this stage is not final-image, runtime, upgrade, rollback or production acceptance.
'''
        (staging / "build-inputs.properties").write_text("".join(key + "=" + value + "\n" for key, value in sorted(properties.items())))
        (staging / "dependency-management.xml").write_text(OVERRIDE)
        (staging / "extensions.cold.xml").write_bytes(cold)
        (staging / "extensions.upstream.xml").write_bytes(original)
        (staging / "builder-debs").mkdir()
        (staging / "runtime-debs").mkdir()
        for pin in packages:
            destination = staging / ("builder-debs" if pin["role"] == "builder" else "runtime-debs") / pin["filename"]
            copy_verified(cache / "packages" / pin["filename"], destination, pin)
        (staging / "Dockerfile.builder.proposal").write_text(dockerfile)
        manifest = {
            "contract": "accesslobby.keycloak-builder-inputs.v2",
            "builderImage": builder,
            "builderDriverSha256": driver_sha256,
            "builderBoundaryChecksSha256": boundary_sha256,
            "sourceBuildPinsSha256": hashlib.sha256(MANIFEST.read_bytes()).hexdigest(),
            "packageAcquisition": {"runtimeCount": 117, "builderCount": 1,
                "totalBytes": sum(pin["bytes"] for pin in packages), "inputs": packages,
                "tlsVerificationDisabled": False, "redirectsAllowed": False,
                "originalBuildFailureCauseEstablished": False},
            "files": [{"name": path.relative_to(staging).as_posix(), "bytes": path.stat().st_size,
                       "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
                      for path in sorted(staging.rglob("*")) if path.is_file()],
            "actualBuildAccepted": False,
        }
        (staging / "builder-input-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
        descriptor = os.open(staging, os.O_DIRECTORY | os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
        publish_directory(staging, output)
        return manifest
    finally:
        if staging.exists():
            shutil.rmtree(staging)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    try:
        result = emit(args.cache, args.output_dir)
    except PackageAcquisitionFailure as error:
        result = {"contract": "accesslobby.keycloak-builder-inputs.v2", "status": "failed",
                          "failure": {"category": error.reason, "filename": error.filename},
                          "actualBuildAccepted": False, "liveChanges": False}
    except ArchiveInputFailure as error:
        result = {"contract": "accesslobby.keycloak-builder-inputs.v2", "status": "failed",
                  "failure": {"category": error.reason, "stage": error.stage},
                  "actualBuildAccepted": False, "liveChanges": False}
    except Exception:
        result = {"contract": "accesslobby.keycloak-builder-inputs.v2", "status": "failed",
                          "failure": {"category": "input_preparation_refused"},
                          "actualBuildAccepted": False, "liveChanges": False}
    if result.get('status') == 'failed':
        encoded = json.dumps(result, sort_keys=True)
        print(encoded)
        # Workflows redirect stdout to the public input manifest. Preserve the
        # same bounded safe failure in the job log when preparation stops early.
        print(encoded, file=sys.stderr)
        raise SystemExit(1)
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()

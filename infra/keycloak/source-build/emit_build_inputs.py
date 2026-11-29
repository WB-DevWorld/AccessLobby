#!/usr/bin/env python3
"""Emit the public pinned BuildKit inputs and a builder-stage proposal outside Git."""

import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import tarfile

from prepare import MANIFEST, OVERRIDE, cold_build_extensions, fetch_verified, require_outside_repo


def emit(cache: Path, output: Path) -> dict:
    cache = require_outside_repo(cache)
    output = require_outside_repo(output)
    if output.exists():
        raise ValueError("fresh_output_directory_required")
    cache.mkdir(parents=True, exist_ok=True)
    pins = json.loads(MANIFEST.read_text())
    source = fetch_verified(pins["source"], cache)
    maven = fetch_verified(pins["mavenArchive"], cache)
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
    output.mkdir(parents=True)
    (output / "build-inputs.properties").write_text("".join(key + "=" + value + "\n" for key, value in sorted(properties.items())))
    (output / "dependency-management.xml").write_text(OVERRIDE)
    (output / "extensions.cold.xml").write_bytes(cold)
    (output / "extensions.upstream.xml").write_bytes(original)
    for path in [source, maven]:
        shutil.copyfile(path, output / path.name)
    dockerfile = f'''# Generated proposal. Root integrates final runtime stages separately.
# Build with --platform linux/amd64 --build-context source_build_inputs=ABSOLUTE_INPUT_DIRECTORY
FROM {builder} AS keycloak_source_build
WORKDIR /build
COPY infra/keycloak/source-build/BuildSource.java /build/BuildSource.java
COPY --from=source_build_inputs build-inputs.properties dependency-management.xml extensions.cold.xml /build/inputs/
COPY --from=source_build_inputs {source.name} /build/work/{source.name}
COPY --from=source_build_inputs {maven.name} /build/work/{maven.name}
RUN printf '%s  %s\\n' '{driver_sha256}' /build/BuildSource.java | sha256sum -c - \\
    && java /build/BuildSource.java /build/inputs/build-inputs.properties /build/work
# Complete verified distribution: /out/keycloak
# Baseline/patched trees, POMs, logs and observed build manifest: /out/source-build-proof
# Final runtime must COPY --from=keycloak_source_build /out/keycloak /opt/keycloak
# Final labels must identify version {pins['derivativeVersion']}, upstream commit and AccessLobby patch provenance.
# Building this stage is not final-image, runtime, upgrade, rollback or production acceptance.
'''
    (output / "Dockerfile.builder.proposal").write_text(dockerfile)
    manifest = {
        "contract": "accesslobby.keycloak-builder-inputs.v1",
        "builderImage": builder,
        "builderDriverSha256": driver_sha256,
        "sourceBuildPinsSha256": hashlib.sha256(MANIFEST.read_bytes()).hexdigest(),
        "files": [{"name": path.name, "bytes": path.stat().st_size, "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}
                  for path in sorted(output.iterdir()) if path.is_file()],
        "actualBuildAccepted": False,
    }
    (output / "builder-input-manifest.json").write_text(json.dumps(manifest, indent=2) + "\n")
    return manifest


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--output-dir", type=Path, required=True)
    args = parser.parse_args()
    print(json.dumps(emit(args.cache, args.output_dir), indent=2))


if __name__ == "__main__":
    main()

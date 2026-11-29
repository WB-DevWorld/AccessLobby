# Owned Keycloak source build

This candidate is **26.8.2-accesslobby.guava1**, an AccessLobby-maintained
derivative of upstream Keycloak 26.8.2. It is not an official patched Keycloak
release. No running release, realm, grant, SMTP setting or WordPress site is
changed by these files.

`pins.json` records the upstream commit, actual source archive, compiler,
Maven wrapper distribution, proposed builder image and fixed Guava artifacts.
`prepare.py` verifies the source, wrapper and license hashes, then adds direct
Maven dependency management for Guava 33.7.2-jre and failureaccess 1.0.3.
Quarkus stays at 3.40.1.1. Existing jsr305/listenablefuture exclusions remain.
The tool writes the complete source and exact minimal patch outside this repo.
It also freezes a deterministic archive of the complete modified source tree;
that source archive is not a built Keycloak distribution.
An approved cold-build delta omits only the optional Maven build-cache optimizer
loader. Its upstream file is preserved and hash-recorded; tests, compiler,
dependency-integrity and security plugins remain unchanged. The original
bootstrap attempt hit routed retrieval failures for three optimizer dependencies;
that is not evidence that Maven Central deleted the artifacts. Baseline and
patched resolution use the identical recorded cold-build configuration.

## Prepare and inspect

Keep a separate unmodified checkout from the same verified archive. Before
patching, capture effective POMs and verbose dependency trees for both
`quarkus/runtime` and `quarkus/deployment`. Include Guava, failureaccess and
their annotation dependencies. An unresolved tree is a blocker, not evidence
of version selection. No Keycloak `guava.version` override property exists.

```sh
python3 infra/keycloak/source-build/prepare.py \
  --cache /absolute/private-build-cache \
  --work-dir /absolute/fresh-owned-source
```

Use the resulting source directory with pinned JDK 21. The upstream wrapper
uses Maven 3.9.16. Its downloaded ZIP must match the recorded checksum. Add the
supported `distributionSha256Sum` property to a build-only copy of its wrapper
properties, or preverify the exact wrapper distribution; record that change.
Never disable certificate verification or dependency checksum checks.

Capture the same effective POMs and trees after patching. Direct dependency
management must select exactly Guava 33.7.2-jre and failureaccess 1.0.3 in both
runtime and augmentation/deployment graphs. Inspect annotation resolution;
do not silently upgrade the whole Quarkus platform. These commands illustrate
the inspection in the upstream source directory:

```sh
./mvnw -C -pl quarkus/runtime help:effective-pom -Doutput=/absolute/runtime-pom.xml
./mvnw -C -pl quarkus/runtime,quarkus/deployment -am dependency:tree -Dverbose \
  -Dincludes=com.google.guava:guava,com.google.guava:failureaccess,org.jspecify:jspecify,com.google.errorprone:error_prone_annotations,com.google.j2objc:j2objc-annotations
```

## CI builder stage

Generate the public BuildKit input context and complete builder-stage proposal
outside Git. The generator verifies the original source and Maven archives;
no vendor source pack or generated archive is committed:

```sh
python3 infra/keycloak/source-build/emit_build_inputs.py \
  --cache /absolute/public-build-cache \
  --output-dir /absolute/fresh-build-inputs
```

The generated `Dockerfile.builder.proposal` uses the immutable Linux amd64
Temurin builder pin and checks the driver hash. Build it from the repository
context with `--build-context source_build_inputs=/absolute/fresh-build-inputs`.
The coordinator combines its `keycloak_source_build` stage with the separately
reviewed final runtime stages. `BuildSource.java` executes, in order:

1. Verify and unpack the original source and exact Maven distribution; retain
   the original optional cache loader and apply the reviewed cold configuration.
2. Capture and validate actual baseline effective POMs and runtime/deployment
   dependency trees before either managed dependency is changed.
3. Apply the hash-bound Guava/failureaccess override, then capture and validate
   the corresponding patched models and trees.
4. Build the complete server with tests enabled and strict checksums. Verify
   the real ZIP's Guava/failureaccess metadata, exact bytes and upstream license.
5. Extract the complete verified distribution to `/out/keycloak` and place
   observed manifests, dependency models/trees and logs in `/out/source-build-proof`.

A failed model, tree, test, checksum or command stops the stage. No source-built
distribution is accepted by the local preparation record. Actual CI execution,
final image scanning and real IAM upgrade/runtime qualification remain required.
The local network failures are retained as retrieval failures, not claims that
published coordinates do not exist.

## Build and verify the complete distribution

The upstream server-only build needs no extra profile. Keep tests enabled:

```sh
./mvnw -C -pl quarkus/deployment,quarkus/dist -am clean install
```

Do not add skip-test, skip-check or removed-artifact options to get a pass.
The wider `distribution` profile includes adapters and is not required for this
server-only candidate. Output is under `quarkus/dist/target`. Verify the actual
archive before extracting it wholesale to `/out/keycloak` in the proposed
`keycloak_source_build` container stage:

```sh
python3 infra/keycloak/source-build/verify_distribution.py \
  /absolute/keycloak-26.8.2.tar.gz --output /absolute/distribution-proof.json
```

Verification checks the actual packaged JAR metadata and pinned bytes, exact
single copies and license presence. It never modifies the distribution and
does not replace the complete vulnerability scan or runtime acceptance.
The final runtime must copy the whole distribution into `/opt/keycloak`,
preserve upstream notices and third-party source/license information, and
carry a clear derivative image version plus source/patch/build provenance.
Do not combine it with old vendor-image JARs.

## Acceptance boundaries

Required: full final-image OS/Java inventory and unchanged vulnerability gate;
real Code+PKCE/identity/client/admission/session/backchannel/MFA/theme tests;
controlled SMTP 587 STARTTLS/verification; isolated existing-database upgrade
and restore; and old-image **with old-database** rollback. A clean source build
or scan alone does not qualify the release. The final runtime base is a separate
reviewed decision. The source-preparation and distribution helpers are checked
with `python3 -m unittest discover -s infra/keycloak/source-build`.
The JDK-only driver checks compile `BuildSource.java` and
`BuildSourceBoundaryChecks.java`, then run `BuildSourceBoundaryChecks`. These
fixture checks are distinct from real Maven tests and IAM qualification.

Primary sources:

- [Keycloak source build instructions](https://github.com/keycloak/keycloak/blob/26.8.2/docs/building.md)
- [Guava fix and regression tests](https://github.com/google/guava/commit/a0d0c36432c4cc7aa4b5063bab9f20d3d18fe9fc)
- [Guava 33.7.2 release](https://github.com/google/guava/releases/tag/v33.7.2)
- [Published Quarkus platform BOM](https://repo.maven.apache.org/maven2/io/quarkus/platform/quarkus-bom/3.40.1.1/quarkus-bom-3.40.1.1.pom)
- [Maven dependency management](https://maven.apache.org/guides/introduction/introduction-to-dependency-mechanism.html)

Relates to #90: source candidate and qualification tooling only. Actual image,
upgrade, rollback and operating acceptance remain separate gates.

# Owned Keycloak source build

> **Retained / archived — not built by default (owner decision, 11 December 2026).**
> The default AccessLobby IAM image is now the official
> `quay.io/keycloak/keycloak` 26.8.2 image built by `infra/keycloak/Dockerfile`
> (theme plus `kc.sh build` only). This owned source build, its Dockerfile
> (`owned-iam.Dockerfile`), inputs and tests are kept so the Guava-patched
> derivative can be reproduced on demand. CI still runs this folder's unit
> tests, but no workflow builds or publishes the owned image automatically; the
> input qualification workflow is manual only. Scanner findings in the official
> image are handled by the reviewed, expiring list in
> `infra/security/image-audit-exceptions.json`. See
> `docs/runbooks/iam-official-image-staging-plan.md`.

This candidate is **26.8.2-accesslobby.guava1**, an AccessLobby-maintained
derivative of upstream Keycloak 26.8.2. It is not an official patched Keycloak
release. No running release, realm, grant, SMTP setting or WordPress site is
changed by these files.

`pins.json` records the upstream commit, actual source archive, compiler,
Maven wrapper distribution, proposed builder image and fixed Guava artifacts.
`prepare.py` verifies the source, wrapper and license hashes, then adds direct
Maven dependency management for runtime Guava 33.7.2-jre and the deployment
TEST dependency failureaccess 1.0.3. Quarkus stays at 3.40.1.1. Existing
exclusions, including the runtime Guava wildcard exclusion, remain unchanged.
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

Capture the same effective POMs and trees after patching. Source12's genuine
CI baseline established these roles; the patched column is a requirement,
not an accepted build result:

| Graph | Observed upstream baseline | Required patched graph |
|---|---|---|
| Runtime | Guava 33.6.0-jre, compile; failureaccess absent | Guava 33.7.2-jre, compile; failureaccess absent |
| Deployment | Guava 33.6.0-jre, compile; failureaccess 1.0.1, test | Guava 33.7.2-jre, compile; failureaccess 1.0.3, test |

Missing/wrong Guava, an incorrect test-helper version/scope, or any helper in
the runtime graph refuses. The unchanged runtime wildcard exclusion is
hash-bound. Direct dependency management does not introduce a new dependency.
Inspect annotation resolution; do not upgrade the whole Quarkus platform.
These commands illustrate inspection in the upstream source directory:

```sh
./mvnw -C -pl quarkus/runtime help:effective-pom -Doutput=/absolute/runtime-pom.xml
./mvnw -C -pl quarkus/runtime,quarkus/deployment -am dependency:tree -Dverbose \
  -Dincludes=com.google.guava:guava,com.google.guava:failureaccess,org.jspecify:jspecify,com.google.errorprone:error_prone_annotations,com.google.j2objc:j2objc-annotations
```

## CI builder stage

Generate the public BuildKit input context and complete builder-stage proposal
outside Git on Linux. The generator verifies the original source and Maven
archives and all118 unchanged `.deb` inputs:117 runtime packages plus the
compiler-only ICU package. No vendor pack, package or generated archive is
committed. Use an owned private parent directory:

```sh
iam_build_root=$(mktemp -d /tmp/accesslobby-iam-build-XXXXXXXX)
python3 infra/keycloak/source-build/emit_build_inputs.py \
  --cache "$iam_build_root/cache" \
  --output-dir "$iam_build_root/inputs"
```

Package acquisition preserves the official timestamped URLs, expected lengths and
SHA256 values. Three workers each permit at most five attempts, with a40second
hard subprocess deadline per attempt and an8minute bundle deadline. Redirects,
wrong/truncated/oversized bytes and unsafe cache entries refuse. Only a complete
verified context is atomically published; existing output/cache data is never
silently overwritten. A bad cache must be investigated explicitly. This changes
transport, and does not establish the cause of earlier wrong-body responses.
The bundle deadline also applies to restored-file hashing and successful worker
completion; a late success cannot become an accepted input receipt.

Source/Maven archives refuse cached links and nonregular files, cap each archive
at128MiB and use fresh owned partial files with no-replace cache publication.
They retain the60second HTTPS socket timeout and the workflow's12minute outer
step bound; the package subprocess deadlines do not apply to archive transport.
The emitter independently rehashes both archives while copying them into its
private context before parsing source metadata. Later cache replacement cannot
alter those verified snapshots or enter the published context.

CI restores only the public archive/package cache using a key derived from
the immutable source/package manifests and acquisition code. The emitter runs
on every restore and rechecks the source/Maven hashes plus every package's size
and hash; a cache hit never skips those checks. A successful preparation saves
the verified inputs before later image or browser work, so another job can
reuse them even if that later work fails. Cache availability is an optional
optimization; it is never a source of authority. No generated realm, credential,
operator file, build output or private configuration is included in that path.

The original broad verify job46456363109 exhausted its8minute bundle budget at
the final builder ICU input, while the same source's native/theme jobs built
successfully. That failure remains retained. The cache follow-up must prove an
actual restored-and-reverified input context and its final image checks; its
implementation alone is not a new build pass. The diagnostic cold-input
workflow remains independent and still exercises the original download path.

The generated `Dockerfile.builder.proposal` uses the immutable Linux amd64
Temurin builder pin and checks ICU, driver and boundary-check hashes. Build the
actual repository Dockerfile with the same named context:

```sh
docker build --platform linux/amd64 \
  --build-context source_build_inputs="$iam_build_root/inputs" \
  -f infra/keycloak/source-build/owned-iam.Dockerfile -t accesslobby-iam:local .
```

Source builds through local Compose explicitly add the build overlay:

```sh
export IAM_BUILD_INPUTS_DIR="$iam_build_root/inputs"
docker compose -f infra/compose.local.yaml -f infra/compose.iam-build.yaml build iam
```

Normal pinned-image Compose operation uses only `infra/compose.local.yaml` and
does not require or parse `IAM_BUILD_INPUTS_DIR`. The source bundle directory is
a build input, never a live service volume. Existing images/pins are not changed
by preparation. Actual image, scan, native and deployment acceptance remain
separate.

The actual Docker builder rechecks ICU before `dpkg`; the runtime installer
requires117 unique safe checksum basenames, refuses extra entries and links,
rechecks every original SHA256 with bounded safe refusal output, and performs
the same kernel-offline installation and exact final117-package inventory.
The independent [30November input review](../../../docs/qa/ten-lanes-2026-11-30/input-review.json)
records reproduced failure cases, component tests and unchanged-cache replay.
The coordinator combines its `keycloak_source_build` stage with the separately
reviewed final runtime stages. `BuildSource.java` executes, in order:

1. Verify and unpack the original source and exact Maven distribution; retain
   the original optional cache loader and apply the reviewed cold configuration.
2. Capture and validate actual baseline effective POMs and runtime/deployment
   dependency trees before either managed dependency is changed.
3. Apply the hash-bound Guava/failureaccess override, then capture and validate
   the corresponding patched models and trees.
4. Build the complete server with tests enabled and strict checksums. Hash
   the actual Maven-repository failureaccess TEST artifact separately. Verify
   one exact runtime Guava JAR and the upstream license; refuse failureaccess
   metadata or implementation classes in any packaged JAR.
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

Verification requires one runtime Guava JAR with the exact fixed metadata and
bytes, the upstream license, and zero packaged test-only failureaccess helpers.
The complete distribution inventory must contain only regular files and
directories. TAR symbolic/hard links and special entries, and nonregular ZIP
entries, refuse: otherwise a linked `.jar` could hide forbidden classes in a
payload whose own name does not end in `.jar`. The
[local parser review](round12-parser-review.json) records this regression and
the separate JRE link-resolution correction.
It never modifies the distribution and does not replace the complete image
vulnerability scan or runtime acceptance. The helper hash is recorded only as
managedTestFailureaccessSha256 after the actual tests-enabled Maven build.
The final runtime must copy the whole distribution into `/opt/keycloak`,
preserve upstream notices and third-party source/license information, and
carry a clear derivative image version plus source/patch/build provenance.
Do not combine it with old vendor-image JARs.

## Evidence precedence

[role-evidence.json](role-evidence.json) records the genuine Source12 graph and
corrects the initial two-runtime-library assumption in the dated
[local preparation record](local-evidence.json). That historical record does not
qualify this role correction. No new local compiler or test pass is claimed
while the executor is unavailable; genuine CI must compile and run the changes.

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

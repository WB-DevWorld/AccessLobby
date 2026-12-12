# Owned IAM runtime candidate

> **Retained / archived — not built by default (owner decision, 11 December 2026).**
> The default IAM image uses the official Keycloak container's own Red Hat UBI
> runtime and Java. This locked Ubuntu runtime and archive JRE are kept only
> for the explicit owned build in `../source-build/owned-iam.Dockerfile`.

Relates to #90. This is an AccessLobby-owned runtime proposal, not the official
Keycloak container or an accepted release. The integrator owns the main
Dockerfile, workflow and shared execution ledger.

The final stage combines the complete reviewed Keycloak source distribution at
/out/keycloak, the pinned Temurin 21.0.13.1+2 JRE, and an immutable Ubuntu 24.04
amd64 base. Existing UID 1000, GID 0, data path, bash, IAM scripts and container
entrypoint remain. HOME points to /opt/keycloak for the private CLI. C.UTF-8
supplies UTF-8 without a generated locale package.

Canonical snapshot 20261211T000000Z supplies all 117 final packages, including
current versions of the original 92 base packages. Each .deb checksum and size is
bound to GPG-verified Canonical metadata. The package stage copies the complete
verified117-file runtime bundle from the separately emitted public build context.
The 11 December security refresh moves both glibc packages to 2.39-0ubuntu8.13.
The builder ICU archive retains its independent 28 November snapshot and checksum.
The earlier public input cache is ineligible for this changed runtime lock.
Before APT, the runtime fence requires 117 unique safe checksum basenames,
exact regular-file directory counts and matching hashes. A duplicate checksum
row cannot stand in for an unchecked package; refusal output omits file content
and untrusted paths. The OS stage installs local
packages with normal APT acquisition inside a kernel-isolated network namespace
(RUN --network=none), and refuses any observed non-loopback interface. It
retains the real dpkg database and compares the entire resulting inventory.
No packages or shared libraries are deleted to hide scanner findings.

The independently solved package graph omits SQLite and Mozilla NSS. The vendor
JRE has no direct ELF dependency on them. X11/audio libraries cover the included
AWT ELF dependencies; this is not qualification of an interactive desktop.
External PKCS11, FIPS or Kerberos providers need separate acceptance.

Combine the source-build stage, packages.Dockerfile and final-stages.Dockerfile
when preparing the actual main Dockerfile. The source stage name must be
keycloak_source_build and its output must be the full /out/keycloak directory.
Do not overlay it onto an older distribution. Only amd64 inputs are locked.

install_jre.py verifies archive size, hash, platform, version, member budgets,
paths and links before atomic installation. install-jre.sh is the minimal Docker
installer for that same already inspected, immutable vendor archive.
Link validation also checks the actual filesystem target and output ancestry:
a directory alias followed by `..` cannot turn a lexically internal target
into an escaping installed link. Chained target/output ancestors refuse;
direct internal symbolic and hard links remain supported. The
[local parser review](../source-build/round12-parser-review.json) records the
owned-fixture reproduction and component limits, without changing vendor pins.
RuntimeFence checks that separate JVM's version, default public CA bundle,
distrusted roots, UTF-8 and actual RSA/AES/HMAC operation. verify-runtime.sh adds
the final UID, data, scripts, tool and library checks. It suppresses Java stderr,
which can echo private JAVA_TOOL_OPTIONS. These are local component assertions,
not observation of the running engine.

Run the local input checks with:

    python3 -m unittest discover -s infra/keycloak/runtime -p 'test_*.py' -q
    python3 infra/keycloak/runtime/verify_lock.py

To replay all Canonical signatures and package hashes, pass --recheck-vendor and
--ubuntu-keyring with the public archive keyring read from the pinned Ubuntu base.
The helper checks that keyring's exact hash, uses a fresh GPG home and accepts no
unsigned or mismatched index. This input replay does not replace image scanning.

APT's --no-download option is unsuitable for these volatile local files: it
stops acquisition before their basenames become absolute dpkg paths. The actual
first CI installation exposed that error. Normal local acquisition, no package
removal, immutable input checks and kernel network isolation remain required.
The source does not disable APT's ordinary sandbox user.

Still mandatory: an actual Docker build, complete image inventory/strict
HIGH/CRITICAL/unfixed/unknown scan, genuine engine/native and old-to-new upgrade
and database recovery, current SMTP delivery and TLS/hostname refusal, and the
applicable signed-in acceptance. No image, deployment, grant, SMTP setting or
WordPress configuration is selected or changed by these files.

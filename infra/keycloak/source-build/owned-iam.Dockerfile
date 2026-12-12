# RETAINED / ARCHIVED (11 December 2026, owner decision): not built or published
# by default. The default IAM image is now infra/keycloak/Dockerfile, based on the
# official quay.io/keycloak/keycloak image. Kept so the owned source build can be
# reproduced on demand; see infra/keycloak/source-build/README.md.
# Build explicitly with -f infra/keycloak/source-build/owned-iam.Dockerfile.
# AccessLobby-maintained security derivative; final image/native qualification required.
# Immutable source, compiler, Maven, runtime and package provenance remain explicit.
# Generated proposal. Root integrates final runtime stages separately.
# Build with --platform linux/amd64 --build-context source_build_inputs=ABSOLUTE_INPUT_DIRECTORY
FROM docker.io/library/eclipse-temurin@sha256:83435ddf44f8299b65d24d1471d884fb31047559708e4013246d9159b75f4ed0 AS keycloak_source_build
# The upstream Kiota/.NET code generator requires genuine ICU globalization.
# This fixed package stays in the compiler stage; no builder OS library is copied into the runtime.
COPY --from=source_build_inputs builder-debs/libicu78_78.2-2ubuntu1_amd64.deb /tmp/accesslobby-builder-libicu78.deb
RUN test -f /tmp/accesslobby-builder-libicu78.deb && test ! -L /tmp/accesslobby-builder-libicu78.deb \
    && test "$(wc -c < /tmp/accesslobby-builder-libicu78.deb)" = 11456466 \
    && printf '%s  %s\n' 'c8b97930f9e365d6d00978144b468ac8397ef07d2fb2c453869f05fc3a98c4ca' /tmp/accesslobby-builder-libicu78.deb | sha256sum --strict --check - \
    && dpkg -i /tmp/accesslobby-builder-libicu78.deb \
    && test "$(dpkg-query -W -f='${Version}' libicu78)" = '78.2-2ubuntu1' \
    && test "$(dpkg-query -W -f='${Architecture}' libicu78)" = 'amd64' \
    && test "$(dpkg-query -W -f='${Status}' libicu78)" = 'install ok installed' \
    && rm /tmp/accesslobby-builder-libicu78.deb \
    && printf '%s\n' 'verified_builder_libicu78'
WORKDIR /build
COPY infra/keycloak/source-build/BuildSource.java infra/keycloak/source-build/BuildSourceBoundaryChecks.java /build/
COPY --from=source_build_inputs build-inputs.properties dependency-management.xml extensions.cold.xml /build/inputs/
COPY --from=source_build_inputs keycloak-e514445f9dcdabc5bdcf67cab56c1e49655de067.tar.gz /build/work/keycloak-e514445f9dcdabc5bdcf67cab56c1e49655de067.tar.gz
COPY --from=source_build_inputs apache-maven-3.9.16-bin.zip /build/work/apache-maven-3.9.16-bin.zip
RUN printf '%s  %s\n' '864d1d2158b207a64d439c1732825ac8f371dbbcff5a3a19148e300e796f1af4' /build/BuildSource.java | sha256sum -c - \
    && printf '%s  %s\n' '76718c86c0c0824954c78971ce0ea7ca64f99eae7afb4198b1a0a08b03f2aa22' /build/BuildSourceBoundaryChecks.java | sha256sum -c - \
    && javac --release 21 -d /build/guard-classes /build/BuildSource.java /build/BuildSourceBoundaryChecks.java \
    && java -cp /build/guard-classes BuildSourceBoundaryChecks \
    && java /build/BuildSource.java /build/inputs/build-inputs.properties /build/work
# Complete verified distribution: /out/keycloak
# Baseline/patched trees, POMs, logs and observed build manifest: /out/source-build-proof
# Final runtime must COPY --from=keycloak_source_build /out/keycloak /opt/keycloak
# Final labels must identify version 26.8.2-accesslobby.guava1, upstream commit and AccessLobby patch provenance.
# Building this stage is not final-image, runtime, upgrade, rollback or production acceptance.

# Export full baseline/patched model, dependency, test and packaged-artifact evidence separately.
FROM scratch AS keycloak_source_proof
COPY --from=keycloak_source_build /out/source-build-proof /

# Verified Canonical snapshot inputs; generated from packages.lock.json.
# Downloaded and hash-checked before context publication; checked again before installation.
FROM scratch AS runtime_os_packages
COPY --from=source_build_inputs runtime-debs/ /debs/

# Proposal to append after the complete keycloak_source_build and
# runtime_os_packages stages. This file does not select a deployment.

FROM ubuntu:24.04@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a AS runtime_verified_jre
ADD --checksum=sha256:18f44fab9065217f3ba61d0eef8a7b5f3c3713aa7293001b0d4ac10ede3850f0 https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.13.1%2B2/OpenJDK21U-jre_x64_linux_hotspot_21.0.13.1_2.tar.gz /tmp/vendor-jre.tar.gz
COPY infra/keycloak/runtime/install-jre.sh /tmp/install-jre.sh
RUN bash /tmp/install-jre.sh /tmp/vendor-jre.tar.gz /out/jre

FROM keycloak_source_build AS runtime_probe_build
COPY infra/keycloak/runtime/RuntimeFence.java /tmp/RuntimeFence.java
RUN mkdir -p /out/runtime-fence && javac --release 21 -d /out/runtime-fence /tmp/RuntimeFence.java

FROM ubuntu:24.04@sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a AS runtime_operating_system
COPY --from=runtime_os_packages /debs /tmp/runtime-debs
COPY infra/keycloak/runtime/deb-files.sha256 infra/keycloak/runtime/expected-packages.tsv infra/keycloak/runtime/assert-offline-network.sh infra/keycloak/runtime/verify-runtime-debs.sh /tmp/runtime-inputs/
COPY infra/keycloak/runtime/install-runtime-packages.sh /tmp/runtime-inputs/install-runtime-packages.sh
RUN --network=none ACCESSLOBBY_OWNED_RUNTIME_BUILD=1 bash /tmp/runtime-inputs/install-runtime-packages.sh /tmp/runtime-inputs /tmp/runtime-debs \
    && rm -rf /tmp/runtime-debs /tmp/runtime-inputs

FROM runtime_operating_system AS accesslobby_owned_iam
LABEL org.opencontainers.image.version="26.8.2-accesslobby.guava1" \
      org.opencontainers.image.source="https://github.com/WB-DevWorld/AccessLobby" \
      io.accesslobby.iam.upstream-revision="e514445f9dcdabc5bdcf67cab56c1e49655de067" \
      io.accesslobby.iam.patched-pom-sha256="9da3cfe0c5bb3dd40b9979a4b5ce19428a29ebf073f491b7a6a6cb9db004db0d" \
      org.opencontainers.image.vendor="AccessLobby" \
      org.opencontainers.image.description="AccessLobby-owned Keycloak source build and pinned archive JRE; qualification required" \
      org.opencontainers.image.base.name="docker.io/library/ubuntu:24.04" \
      org.opencontainers.image.base.digest="sha256:9a04f13b3f80ef056361e30868593b1cfd2279fe19e4081cb93a90bf56819d6a"
ENV JAVA_HOME=/opt/java/openjdk \
    HOME=/opt/keycloak \
    PATH=/opt/java/openjdk/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin \
    LANG=C.UTF-8 \
    LC_ALL=C.UTF-8 \
    KC_RUN_IN_CONTAINER=true
COPY --from=runtime_verified_jre /out/jre /opt/java/openjdk
# Full new distribution only: no stale jars from an earlier Keycloak image.
COPY --from=keycloak_source_build --chown=1000:0 /out/keycloak /opt/keycloak
COPY --from=keycloak_source_build /out/source-build-proof/source-build.properties /opt/accesslobby-source-build/source-build.properties
COPY --chown=1000:0 infra/keycloak/themes/accesslobby /opt/keycloak/themes/accesslobby
COPY --from=runtime_probe_build /out/runtime-fence /opt/accesslobby-runtime
COPY infra/keycloak/runtime/verify-runtime.sh infra/keycloak/runtime/check-native-libraries.sh /opt/accesslobby-runtime/
COPY infra/keycloak/runtime/runtime-inputs.json infra/keycloak/runtime/packages.lock.json /opt/accesslobby-runtime/
RUN set -eu; \
    if getent passwd keycloak >/dev/null; then test "$(id -u keycloak)" = 1000; \
    elif getent passwd 1000 >/dev/null; then \
      prior_user="$(getent passwd 1000 | cut -d: -f1)"; \
      usermod --login keycloak --home /opt/keycloak --shell /bin/bash --gid 0 "$prior_user"; \
    else useradd --uid 1000 --gid 0 --home-dir /opt/keycloak --shell /bin/bash keycloak; fi; \
    install -d -o 1000 -g 0 -m 0750 /opt/keycloak/data; \
    chmod 0555 /opt/accesslobby-runtime/verify-runtime.sh /opt/accesslobby-runtime/check-native-libraries.sh
USER 1000:0
WORKDIR /
# This separate process verifies the owned runtime; it does not certify the engine.
RUN /opt/accesslobby-runtime/verify-runtime.sh
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]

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
LABEL org.opencontainers.image.vendor="AccessLobby" \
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

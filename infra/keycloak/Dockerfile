# AccessLobby IAM image: the official Keycloak container, optimized for
# PostgreSQL, with the AccessLobby login theme. Owner decision, 11 December 2026.
# Pattern: https://www.keycloak.org/server/containers ("Writing your optimized
# Keycloak Dockerfile"). Builder and final use the same digest-pinned official image.
# The retained owned source build lives in infra/keycloak/source-build/ and is
# not built by default. Building this image deploys nothing.
FROM quay.io/keycloak/keycloak:26.8.4-2@sha256:d6fa62cdbf02f731d58ecc23d26dc90d3696a7bd839d6452189ad19b454bb165 AS builder
# Build-time options, matching the runtime settings in the Compose files.
# PAR is off: no AccessLobby client uses it, and from 26.8.3 a disabled
# feature is no longer advertised in discovery. The gateway refuses it too.
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true \
    KC_EVENT_METRICS_USER_ENABLED=true \
    KC_FEATURES_DISABLED=par \
    KC_SPI_COOKIE__PROVIDER=secure-names
COPY --chown=1000:0 infra/keycloak/themes/accesslobby /opt/keycloak/themes/accesslobby
# Keycloak's cookies get names that start with "__Secure-" (infra/keycloak/cookie-names).
COPY --chown=1000:0 infra/keycloak/cookie-names /tmp/cookie-names
RUN bash /tmp/cookie-names/build.sh /opt/keycloak /tmp/cookie-names/src \
    /opt/keycloak/providers/accesslobby-cookie-names.jar /opt/keycloak/themes/accesslobby/login/resources/js
# Email code on a new browser and the compulsory second step (SIC-001), as required
# actions. reconcile-realm.sh registers them and switches each on or off.
COPY --chown=1000:0 infra/keycloak/sign-in-checks /tmp/sign-in-checks
RUN bash /tmp/sign-in-checks/build.sh /opt/keycloak /tmp/sign-in-checks/src \
    /opt/keycloak/providers/accesslobby-sign-in-checks.jar
# Lets the settings job (reconcile-realm.sh) run its admin commands in one Java process.
COPY --chown=1000:0 infra/keycloak/admin-session /tmp/admin-session
RUN bash /tmp/admin-session/build.sh /opt/keycloak /tmp/admin-session
# Widely used passwords that the realm's password rules refuse. Keycloak does not
# start when the rules name a list the image lacks, so never remove or rename it.
COPY --chown=1000:0 infra/keycloak/common-passwords.txt /opt/keycloak/data/password-blacklists/common-passwords.txt
RUN /opt/keycloak/bin/kc.sh build

# NSS and SQLite come with the base image because the Java package names NSS. Java
# uses NSS only when the host runs in FIPS mode, which AccessLobby does not, and
# only NSS uses SQLite. The final image leaves out all seven packages (IAM-PATCH-002).
# This stage updates the package list and refuses if anything but Java needs them.
FROM registry.access.redhat.com/ubi9/ubi:9.9-1798025677@sha256:2d21cd0f4df65ece0483d3c4469887d09070077ebef20efb9f3da67016718096 AS packages
COPY --from=builder /var/lib/rpm/ /removal/rpm/
RUN set -eu; \
    unused='nspr nss nss-softokn nss-softokn-freebl nss-sysinit nss-util sqlite-libs'; \
    rpm --dbpath /removal/rpm -e --test --noscripts $unused java-21-openjdk-headless; \
    rpm --dbpath /removal/rpm -q --qf '[%{FILEMODES:perms} %{FILENAMES}\n]' $unused \
        | sed -n '/^d/!s/^[^ ]* //p' > /removal/files; \
    test -s /removal/files; \
    rpm --dbpath /removal/rpm -e --justdb --nodeps --noscripts $unused; \
    rm -f /removal/rpm/rpmdb.sqlite-* /removal/rpm/.rpm.lock

FROM quay.io/keycloak/keycloak:26.8.4-2@sha256:d6fa62cdbf02f731d58ecc23d26dc90d3696a7bd839d6452189ad19b454bb165
COPY --from=builder --chown=1000:0 /opt/keycloak/ /opt/keycloak/
USER root
RUN --mount=type=bind,from=packages,source=/removal,target=/removal \
    set -eu; \
    while IFS= read -r file; do rm -f -- "$file"; test ! -e "$file"; done < /removal/files; \
    rm -f /var/lib/rpm/rpmdb.sqlite-*
COPY --from=packages /removal/rpm/ /var/lib/rpm/
LABEL org.opencontainers.image.source="https://github.com/WB-DevWorld/AccessLobby" \
      org.opencontainers.image.description="Official Keycloak 26.8.4 optimized for PostgreSQL with the AccessLobby theme; qualification required" \
      io.accesslobby.iam.base="quay.io/keycloak/keycloak:26.8.4-2@sha256:d6fa62cdbf02f731d58ecc23d26dc90d3696a7bd839d6452189ad19b454bb165"
# KC_DB stays a runtime setting so development fixtures can still use
# start-dev. Health and metrics match the persisted build options.
# KC_RUN_IN_CONTAINER makes kc.sh size the heap from the container memory
# limit (MaxRAMPercentage=70 by default); always set a limit.
# KC_FEATURES_DISABLED repeats the build option so start-dev (CI and
# development fixtures re-augment) also keeps PAR off.
ENV KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true \
    KC_EVENT_METRICS_USER_ENABLED=true \
    KC_FEATURES_DISABLED=par \
    KC_SPI_COOKIE__PROVIDER=secure-names \
    KC_RUN_IN_CONTAINER=true
USER 1000
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]

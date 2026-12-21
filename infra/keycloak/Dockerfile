# AccessLobby IAM image: the official Keycloak container, optimized for
# PostgreSQL, with the AccessLobby login theme. Owner decision, 11 December 2026.
# Pattern: https://www.keycloak.org/server/containers ("Writing your optimized
# Keycloak Dockerfile"). Both stages use the same digest-pinned official image.
# The retained owned source build lives in infra/keycloak/source-build/ and is
# not built by default. Building this image deploys nothing.
FROM quay.io/keycloak/keycloak:26.8.2-4@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43 AS builder
# Build-time options, matching the runtime settings in the Compose files.
ENV KC_DB=postgres \
    KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true \
    KC_EVENT_METRICS_USER_ENABLED=true
COPY --chown=1000:0 infra/keycloak/themes/accesslobby /opt/keycloak/themes/accesslobby
RUN /opt/keycloak/bin/kc.sh build

FROM quay.io/keycloak/keycloak:26.8.2-4@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43
COPY --from=builder --chown=1000:0 /opt/keycloak/ /opt/keycloak/
LABEL org.opencontainers.image.source="https://github.com/WB-DevWorld/AccessLobby" \
      org.opencontainers.image.description="Official Keycloak 26.8.2 optimized for PostgreSQL with the AccessLobby theme; qualification required" \
      io.accesslobby.iam.base="quay.io/keycloak/keycloak:26.8.2-4@sha256:b12c63c23040beff917078db3d32acfefae21383dc96362cd4b47dd7a9e3ec43"
# KC_DB stays a runtime setting so development fixtures can still use
# start-dev. Health and metrics match the persisted build options.
# KC_RUN_IN_CONTAINER makes kc.sh size the heap from the container memory
# limit (MaxRAMPercentage=70 by default); always set a limit.
ENV KC_HEALTH_ENABLED=true \
    KC_METRICS_ENABLED=true \
    KC_EVENT_METRICS_USER_ENABLED=true \
    KC_RUN_IN_CONTAINER=true
USER 1000
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD ["start", "--optimized"]

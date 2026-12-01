FROM nginx:1.31.10-alpine-slim@sha256:c293b28729906d97fa5302fce3bd79bd27a3ea9a5d9604e21c6ff0ebf14549fc
# Alpine's signed OpenSSL security rebuild; original application versions stay fixed.
# Full-image OS/language coverage and HIGH/CRITICAL gates still apply.
ADD --checksum=sha256:aeefa2c86329553f6303cec6eeff7a36fd4045828ad94116d6a0cbf1e3d1fef5 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.9-r2.apk /tmp/accesslobby-openssl/libcrypto3.apk
ADD --checksum=sha256:d7650314d10804e342c36b73f7258c3420376933689ebe985a65627767666daa https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.9-r2.apk /tmp/accesslobby-openssl/libssl3.apk
RUN test "$(apk --print-arch)" = x86_64 \
    && apk add --no-cache --no-network /tmp/accesslobby-openssl/libcrypto3.apk /tmp/accesslobby-openssl/libssl3.apk \
    && rm -rf /tmp/accesslobby-openssl
COPY infra/iam-gateway/default.conf /etc/nginx/conf.d/default.conf

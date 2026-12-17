FROM nginx:1.31.10-alpine-slim@sha256:c293b28729906d97fa5302fce3bd79bd27a3ea9a5d9604e21c6ff0ebf14549fc
# Alpine's signed OpenSSL and BusyBox security rebuilds; original application versions stay fixed.
# Full-image OS/language coverage and HIGH/CRITICAL gates still apply.
ADD --checksum=sha256:4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.10-r0.apk /tmp/accesslobby-alpine/libcrypto3.apk
ADD --checksum=sha256:f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.10-r0.apk /tmp/accesslobby-alpine/libssl3.apk
ADD --checksum=sha256:5aa726009dd00e4b0f07cc78b8ed7310c02dd628e2cc093cd8d2af577538b88b https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r32.apk /tmp/accesslobby-alpine/busybox.apk
ADD --checksum=sha256:d07c503fd58968b3246c37a03084f053e58aaa81e7317a89983e603e93c30b8b https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r32.apk /tmp/accesslobby-alpine/busybox-binsh.apk
ADD --checksum=sha256:4e3079af6bfb7ff406283fca446100744543defdbae4baa61b1787028e4d7739 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r32.apk /tmp/accesslobby-alpine/ssl_client.apk
RUN test "$(apk --print-arch)" = x86_64 \
    && apk add --no-cache --no-network \
      /tmp/accesslobby-alpine/libcrypto3.apk /tmp/accesslobby-alpine/libssl3.apk \
      /tmp/accesslobby-alpine/busybox.apk /tmp/accesslobby-alpine/busybox-binsh.apk \
      /tmp/accesslobby-alpine/ssl_client.apk \
    && rm -rf /tmp/accesslobby-alpine
COPY infra/iam-gateway/default.conf /etc/nginx/conf.d/default.conf

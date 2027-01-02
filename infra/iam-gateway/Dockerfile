FROM nginx:1.31.11-alpine-slim@sha256:16e1ee2677b0d3bd86f318c5d92e53e77fd84ee60a51313f712b805367059865
# Alpine's signed OpenSSL and BusyBox security rebuilds; original application versions stay fixed.
# Full-image OS/language coverage and HIGH/CRITICAL gates still apply.
ADD --checksum=sha256:4d83ddbbfb98473a7a203abcef0388a1ded210d9e08d9605cc3efb1f5904c817 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.10-r0.apk /tmp/accesslobby-alpine/libcrypto3.apk
ADD --checksum=sha256:f854b75592662f5cf4057386deda2af70b88cf24c688ab516c45bb08039534a4 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.10-r0.apk /tmp/accesslobby-alpine/libssl3.apk
ADD --checksum=sha256:a3b1ce37f7196f6996a01815b530cbabbef2240880d453302b5a6e5bc9f24dc2 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-1.37.0-r35.apk /tmp/accesslobby-alpine/busybox.apk
ADD --checksum=sha256:be137b9cc3e728ce2535d1f32eaeb7700865e7595562c61a2962913e21bf7b6e https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/busybox-binsh-1.37.0-r35.apk /tmp/accesslobby-alpine/busybox-binsh.apk
ADD --checksum=sha256:80d68aab6e9dbab419e3c0b1db4ad09ba3bd383fcb70661508fc2f1a2625bbcf https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/ssl_client-1.37.0-r35.apk /tmp/accesslobby-alpine/ssl_client.apk
RUN test "$(apk --print-arch)" = x86_64 \
    && apk add --no-cache --no-network \
      /tmp/accesslobby-alpine/libcrypto3.apk /tmp/accesslobby-alpine/libssl3.apk \
      /tmp/accesslobby-alpine/busybox.apk /tmp/accesslobby-alpine/busybox-binsh.apk \
      /tmp/accesslobby-alpine/ssl_client.apk \
    && rm -rf /tmp/accesslobby-alpine
COPY infra/iam-gateway/default.conf /etc/nginx/conf.d/default.conf
# With two gateways beside each other, each takes its share of the limits.
COPY --chmod=0755 infra/iam-gateway/40-share-limits.sh /docker-entrypoint.d/40-share-limits.sh

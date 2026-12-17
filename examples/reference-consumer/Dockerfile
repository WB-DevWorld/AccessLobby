FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS production-dependencies
ENV NODE_ENV=production
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY examples/reference-consumer/package.json examples/reference-consumer/package.json
RUN pnpm install --frozen-lockfile --filter @accesslobby/reference-consumer --prod
FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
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
ENV NODE_ENV=production PORT=4000
WORKDIR /app
# The consumer uses node directly; installation tools and caches stay out of runtime.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/pnpm /usr/local/lib/node_modules/corepack \
    /opt/yarn-v* /root/.npm /root/.local/share/pnpm /root/.cache/node/corepack /root/.cache/yarn \
    /home/node/.npm /home/node/.local/share/pnpm /home/node/.cache/node/corepack /home/node/.cache/yarn \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/pnpm /usr/local/bin/pnpx \
    /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/examples/reference-consumer/node_modules ./examples/reference-consumer/node_modules
COPY --from=production-dependencies /app/examples/reference-consumer/package.json ./examples/reference-consumer/package.json
COPY examples/reference-consumer/server.mjs examples/reference-consumer/policy.mjs \
  examples/reference-consumer/logout.mjs examples/reference-consumer/account-links.mjs \
  examples/reference-consumer/config.mjs examples/reference-consumer/diagnostics.mjs \
  examples/reference-consumer/memberships.mjs examples/reference-consumer/app-entry.mjs \
  examples/reference-consumer/notes.mjs examples/reference-consumer/peer-sessions.mjs \
  examples/reference-consumer/sign-in-failures.mjs examples/reference-consumer/bounded-maps.mjs \
  examples/reference-consumer/
USER node
WORKDIR /app/examples/reference-consumer
EXPOSE 4000
CMD ["node", "server.mjs"]

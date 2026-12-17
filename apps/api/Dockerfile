FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile
COPY apps/api apps/api
RUN pnpm --filter @accesslobby/api build
FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS production-dependencies
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
RUN pnpm install --frozen-lockfile --prod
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
ENV NODE_ENV=production
WORKDIR /app
# Compiled runtime commands use node directly; package managers stay in build stages.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/pnpm /usr/local/lib/node_modules/corepack \
    /opt/yarn-v* /root/.npm /root/.local/share/pnpm /root/.cache/node/corepack /root/.cache/yarn \
    /home/node/.npm /home/node/.local/share/pnpm /home/node/.cache/node/corepack /home/node/.cache/yarn \
    && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/pnpm /usr/local/bin/pnpx \
    /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=production-dependencies /app/node_modules ./node_modules
COPY --from=production-dependencies /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=production-dependencies /app/apps/api/package.json ./apps/api/package.json
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/api/migrations ./apps/api/migrations
WORKDIR /app/apps/api
# The API and `node dist/migrate.js` only read the root-owned compiled code and
# SQL migrations, so both run as the base image's unprivileged node user (uid 1000).
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]

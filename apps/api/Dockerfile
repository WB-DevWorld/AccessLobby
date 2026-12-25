FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS build
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
RUN pnpm install --frozen-lockfile
COPY apps/api apps/api
RUN pnpm --filter @accesslobby/api build
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0 AS production-dependencies
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/api/package.json apps/api/package.json
RUN pnpm install --frozen-lockfile --prod
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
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
# A new volume mounted here inherits this ownership, so the migration job can write
# the API's database connection (SEC-004) and the activation worker's secret (ACT-002).
# iam-config reads the secret as the same uid (1000). The outside sign-in service
# keeps its own keys the same way (EXT-003).
RUN install -d -o node -g node -m 0700 /var/lib/accesslobby/database /var/lib/accesslobby/activation-worker /var/lib/accesslobby/outside-sign-in
# The API and `node dist/migrate.js` only read the root-owned compiled code and
# SQL migrations, so both run as the base image's unprivileged node user (uid 1000).
USER node
EXPOSE 3001
CMD ["node", "dist/main.js"]

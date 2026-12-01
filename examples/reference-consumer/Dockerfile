FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS production-dependencies
ENV NODE_ENV=production
WORKDIR /app
RUN npm install -g pnpm@11.19.0
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY examples/reference-consumer/package.json examples/reference-consumer/package.json
RUN pnpm install --frozen-lockfile --filter @accesslobby/reference-consumer --prod
FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5
# Alpine's signed OpenSSL security rebuild; original application versions stay fixed.
# Full-image OS/language coverage and HIGH/CRITICAL gates still apply.
ADD --checksum=sha256:aeefa2c86329553f6303cec6eeff7a36fd4045828ad94116d6a0cbf1e3d1fef5 https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libcrypto3-3.5.9-r2.apk /tmp/accesslobby-openssl/libcrypto3.apk
ADD --checksum=sha256:d7650314d10804e342c36b73f7258c3420376933689ebe985a65627767666daa https://dl-cdn.alpinelinux.org/alpine/v3.24/main/x86_64/libssl3-3.5.9-r2.apk /tmp/accesslobby-openssl/libssl3.apk
RUN test "$(apk --print-arch)" = x86_64 \
    && apk add --no-cache --no-network /tmp/accesslobby-openssl/libcrypto3.apk /tmp/accesslobby-openssl/libssl3.apk \
    && rm -rf /tmp/accesslobby-openssl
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
  examples/reference-consumer/
USER node
WORKDIR /app/examples/reference-consumer
EXPOSE 4000
CMD ["node", "server.mjs"]

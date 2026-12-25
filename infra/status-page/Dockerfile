# Public status page (STS-001). Build context: the repository root, for the shared colours.
FROM node:24.24.0-alpine3.24@sha256:0a86784c21bbebb1d901d01fcfb06659da580c0d7e81a712d93e4fa2fb3a89f0
WORKDIR /app
COPY design/tokens.json infra/status-page/services.mjs infra/status-page/status.mjs infra/status-page/page.mjs infra/status-page/server.mjs ./
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]

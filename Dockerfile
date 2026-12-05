# Cloud Run image for this npm-managed Express + MCP SDK server.
#
# Read by the Cloud Build triggers (push-to-main and tag-on-v*). The build
# context is this repo's root, so every COPY path is relative to it. The
# deploy repo's Dockerfile.cloudrun mirrors this layout but prefixes each COPY
# with the app repo directory name, because ./deploy.sh stages from a sibling.
#
# Entry point is build/http.js, NOT build/index.js — index.js is the stdio
# transport for local installs and would exit immediately here.

# ---- builder -------------------------------------------------------------
FROM node:22-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json tsconfig.json ./
# --ignore-scripts: the dev tree contains @keyv/sqlite, whose sqlite3 native
# build needs python3/make/g++ and is never used at build time (tsc only needs
# the type declarations). Skipping it keeps the toolchain out of the image.
RUN npm ci --ignore-scripts

COPY src ./src
RUN npm run build

# ---- runner --------------------------------------------------------------
FROM node:22-alpine AS runner
WORKDIR /app

RUN apk add --no-cache curl tini

COPY package.json package-lock.json ./
# --omit=dev drops @keyv/sqlite, so no native build here either.
# --ignore-scripts is REQUIRED, not an optimization: package.json has a
# `prepare` script that runs tsc, and tsc is a devDependency, so a plain
# `npm ci --omit=dev` fails this layer outright. Verified that the only
# production install script it skips (protobufjs, via keyv-firestore) is a
# no-op for consumers -- keyv-firestore constructs fine without it.
RUN npm ci --omit=dev --ignore-scripts

COPY --from=builder /app/build ./build

# /health is the probe. Do not probe /mcp: GET /mcp answers 405 by design in
# stateless mode, which `curl -sf` treats as a failure.
RUN printf '#!/bin/sh\ncurl -sf http://localhost:${PORT:-8080}/health || exit 1\n' > /app/healthcheck.sh && \
    chmod +x /app/healthcheck.sh

ENV PORT=8080
ENV NODE_ENV=production

USER node

HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD /app/healthcheck.sh

# tini gives a real PID 1, so SIGTERM on scale-down is handled cleanly.
ENTRYPOINT ["/sbin/tini", "--", "node", "build/http.js"]

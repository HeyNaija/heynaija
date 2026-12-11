# One Dockerfile for both apps: `--target api` or `--target web`.
# Debian rather than Alpine: sharp and Next ship glibc builds first.
FROM node:24.23-bookworm-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH CI=true
RUN corepack enable
WORKDIR /repo

# Dependencies first, so code changes do not reinstall them.
FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/db/package.json packages/db/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
# Next.js reads its proxy targets when it builds, so they are fixed here. These
# are addresses on the deployment's private Docker network: the API is reached
# through the proxy container, which sends each call to the copy that serves
# (infra/deploy/compose.yml, docs/adr/0041).
ARG API_INTERNAL_URL=http://proxy:4000
ARG KRATOS_INTERNAL_URL=http://kratos:4433
ENV API_INTERNAL_URL=$API_INTERNAL_URL KRATOS_INTERNAL_URL=$KRATOS_INTERNAL_URL NEXT_TELEMETRY_DISABLED=1
RUN pnpm build

# The API with only its production dependencies (the db package included).
FROM build AS api-bundle
RUN pnpm --filter @heynaija/api deploy --prod --legacy /out

# --- API, its CLI commands and database migrations ---
FROM base AS api
ENV NODE_ENV=production
COPY --from=api-bundle --chown=node:node /out /app
USER node
WORKDIR /app
EXPOSE 4000
# Runs API_WORKERS copies of main.js on one port (src/workers.ts); one when unset.
CMD ["node", "dist/workers.js"]

# --- Video worker: the API's code plus ffmpeg, running only the video queue consumer.
# ffmpeg lives here and nowhere else, so the API image never decodes untrusted video.
# The worker holds videos "quarantined" until a scanner is set: docs/safety/video-scanning.md.
FROM api AS video-worker
USER root
# Pinned (ADR 0019 section 3.4). Debian drops a superseded version, so a security release
# makes this build fail until someone bumps it and re-runs the video tests: that is the point.
# No workflow builds this target yet (build-images.yml builds only api and web), so the pin
# is unverified until someone runs `docker buildx build --target video-worker .`.
ARG FFMPEG_VERSION=7:5.1.9-0+deb12u1
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg=${FFMPEG_VERSION} \
 && rm -rf /var/lib/apt/lists/*
USER node
CMD ["node", "dist/video/worker-main.js"]

# --- Web app: Next.js's standalone server and its static files ---
FROM node:24.23-bookworm-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
# Runs WEB_WORKERS copies of server.js on one port (apps/web/workers.mjs).
COPY --from=build --chown=node:node /repo/apps/web/workers.mjs ./apps/web/workers.mjs
# compose.yml's KEEP_ALIVE_TIMEOUT keeps the proxy's connections to the web app safe
# (docs/adr/0041, decision 7). Fails the build if a Next.js upgrade stops reading it.
RUN grep -q 'process.env.KEEP_ALIVE_TIMEOUT' apps/web/server.js \
  || { echo "apps/web/server.js no longer reads KEEP_ALIVE_TIMEOUT (docs/adr/0041, decision 7)" >&2; exit 1; }
USER node
EXPOSE 3000
CMD ["node", "apps/web/workers.mjs"]

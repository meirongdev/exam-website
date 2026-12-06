# syntax=docker/dockerfile:1

# exam-website: Next.js (standalone output) + the migration bundle for the initContainer.
#
# Built natively per architecture (linux/amd64 on an amd64 runner, linux/arm64 on an arm64
# runner) and stitched into one multi-arch image by .github/workflows/image.yml. Nothing is
# cross-compiled or emulated: sharp's native binary and the Next/Turbopack toolchain must
# match the machine they run on, and the standalone trace only contains the build machine's.
#
# The image holds code only. The exam data (database snapshot, page images, test.json, PDFs,
# audio) is copyrighted: .dockerignore keeps it out of the build context, and the guard below
# fails the build if any of it still ends up in the output.

ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    NEXT_TELEMETRY_DISABLED=1 \
    CI=true
WORKDIR /app
# Node 25+ no longer ships corepack, so install the exact pnpm version package.json pins.
COPY package.json ./
RUN npm install -g "pnpm@$(node -p "require('./package.json').packageManager.split('@')[1]")" && rm package.json

FROM base AS deps
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --ignore-scripts

FROM deps AS build
COPY . .
RUN pnpm build
# One self-contained file for `node migrate.mjs`: the runtime image has neither tsx nor the
# dev dependencies. pg-native is an optional pg add-on that is not installed.
RUN pnpm exec esbuild scripts/migrate.ts \
      --bundle --platform=node --format=esm --target=node22 --external:pg-native \
      --banner:js="import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" \
      --outfile=dist/migrate.mjs
# Guard: nothing copyrighted or secret may be in what we ship.
RUN set -eu; \
    bad="$(find .next/standalone \( -name '.data' -o -name 'materials' -o -name '.env' -o -name '.env.*' -o -name '*.pdf' -o -name '*.mp3' -o -name '*.m4a' -o -name 'pglite' \) -not -path '*/node_modules/*' | head -5)"; \
    if [ -n "$bad" ]; then echo "refusing to build: exam data or secrets in the standalone output:"; echo "$bad"; exit 1; fi; \
    src="$(find .next/standalone -maxdepth 1 \( -name src -o -name scripts -o -name docs -o -name tests -o -name '*.md' \) | head -5)"; \
    if [ -n "$src" ]; then echo "refusing to build: source files in the standalone output (see outputFileTracingExcludes):"; echo "$src"; exit 1; fi

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/.next/standalone ./
COPY --from=build --chown=node:node /app/.next/static ./.next/static
COPY --from=build --chown=node:node /app/dist/migrate.mjs ./migrate.mjs
COPY --from=build --chown=node:node /app/drizzle ./drizzle
# Next writes its cache here at runtime; the Deployment mounts an emptyDir on it so the root
# filesystem can stay read-only.
RUN mkdir -p .next/cache && chown node:node .next/cache
USER node
EXPOSE 3000
CMD ["node", "server.js"]

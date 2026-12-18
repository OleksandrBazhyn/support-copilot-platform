FROM docker.io/library/node:22-bookworm-slim AS build
WORKDIR /app
# better-sqlite3 compiles from source; the compilers stay out of the final
# image. openssl lets the Prisma install script pick the right schema engine.
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ openssl \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/call-journal/package.json ./apps/call-journal/
COPY packages/uspacy-client/package.json ./packages/uspacy-client/
RUN npm ci
COPY apps/call-journal/nest-cli.json apps/call-journal/tsconfig.json apps/call-journal/tsconfig.build.json ./apps/call-journal/
# the build runs `prisma generate` (prebuild), the client is not in git
COPY apps/call-journal/prisma ./apps/call-journal/prisma
COPY apps/call-journal/prisma7.config.ts ./apps/call-journal/
COPY apps/call-journal/src ./apps/call-journal/src
COPY packages/uspacy-client/tsconfig.json packages/uspacy-client/tsconfig.build.json ./packages/uspacy-client/
COPY packages/uspacy-client/src ./packages/uspacy-client/src
# the package goes first: call-journal imports its compiled dist
RUN npm run build -w @support-copilot/uspacy-client \
  && npm run build -w call-journal

FROM build AS prod-deps
RUN npm prune --omit=dev \
  # npm nests a dependency here only on a version conflict
  && mkdir -p apps/call-journal/node_modules

FROM docker.io/library/node:22-bookworm-slim
WORKDIR /app
# the Prisma CLI picks its schema engine by the OpenSSL version
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*
COPY --from=prod-deps /app/apps/call-journal/package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/call-journal/node_modules ./node_modules
COPY --from=build /app/apps/call-journal/dist ./dist
# node_modules/@support-copilot/uspacy-client is a workspace symlink to here
COPY --from=build /app/packages/uspacy-client/package.json ./packages/uspacy-client/
COPY --from=build /app/packages/uspacy-client/dist ./packages/uspacy-client/dist
# the migrations run on every start (see CMD), so the Prisma CLI, the schema
# and its config stay in this image
COPY --from=build /app/apps/call-journal/prisma ./prisma
COPY --from=build /app/apps/call-journal/prisma7.config.ts ./
# a new named volume takes its ownership from this directory
RUN mkdir data && chown node:node data
# no update check on start
ENV CHECKPOINT_DISABLE=1
USER node
# 1. copy the DB if there are migrations to apply, 2. migrate, 3. start. A
# failure at any step stops the start: no migration without a copy to go back
# to, and the app never sees a half-migrated DB.
CMD ["sh", "-c", "node dist/backup/backup-cli.js && ./node_modules/.bin/prisma migrate deploy && exec node dist/main.js"]

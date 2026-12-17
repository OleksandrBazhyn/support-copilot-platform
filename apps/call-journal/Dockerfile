FROM docker.io/library/node:22-bookworm-slim AS build
WORKDIR /app
# better-sqlite3 compiles from source; these stay out of the final image
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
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
RUN npm run build -w call-journal && npm prune --omit=dev \
  # npm nests a dependency here only on a version conflict
  && mkdir -p apps/call-journal/node_modules

FROM docker.io/library/node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/apps/call-journal/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/call-journal/node_modules ./node_modules
COPY --from=build /app/apps/call-journal/dist ./dist
# a new named volume takes its ownership from this directory
RUN mkdir data && chown node:node data
USER node
CMD ["node", "dist/main.js"]

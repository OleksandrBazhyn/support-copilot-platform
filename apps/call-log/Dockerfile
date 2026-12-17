FROM docker.io/library/node:22-bookworm-slim AS build
WORKDIR /app
# better-sqlite3 compiles from source; these stay out of the final image
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
COPY apps/call-log/package.json ./apps/call-log/
COPY packages/uspacy-client/package.json ./packages/uspacy-client/
RUN npm ci
COPY apps/call-log/nest-cli.json apps/call-log/tsconfig.json apps/call-log/tsconfig.build.json ./apps/call-log/
COPY apps/call-log/src ./apps/call-log/src
RUN npm run build -w call-log && npm prune --omit=dev \
  # npm nests a dependency here only on a version conflict
  && mkdir -p apps/call-log/node_modules

FROM docker.io/library/node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/apps/call-log/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/call-log/node_modules ./node_modules
COPY --from=build /app/apps/call-log/dist ./dist
# a new named volume takes its ownership from this directory
RUN mkdir data && chown node:node data
USER node
CMD ["node", "dist/main.js"]

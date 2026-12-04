FROM docker.io/library/node:22-bookworm-slim AS build
WORKDIR /app
# better-sqlite3 compiles from source; these stay out of the final image
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY nest-cli.json tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM docker.io/library/node:22-bookworm-slim
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# a new named volume takes its ownership from this directory
RUN mkdir data && chown node:node data
USER node
CMD ["node", "dist/main.js"]

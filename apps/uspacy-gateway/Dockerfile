FROM docker.io/library/node:22-bookworm-slim AS build
WORKDIR /app
# only the manifests first: the dependency layer is rebuilt when they change,
# not on every edit of the code. No native modules here, so no compilers.
COPY package.json package-lock.json ./
COPY apps/uspacy-gateway/package.json ./apps/uspacy-gateway/
COPY packages/uspacy-client/package.json ./packages/uspacy-client/
RUN npm ci
COPY apps/uspacy-gateway/nest-cli.json apps/uspacy-gateway/tsconfig.json apps/uspacy-gateway/tsconfig.build.json ./apps/uspacy-gateway/
COPY apps/uspacy-gateway/src ./apps/uspacy-gateway/src
COPY packages/uspacy-client/tsconfig.json packages/uspacy-client/tsconfig.build.json ./packages/uspacy-client/
COPY packages/uspacy-client/src ./packages/uspacy-client/src
# the package goes first: the gateway imports its compiled dist
RUN npm run build -w @support-copilot/uspacy-client \
  && npm run build -w uspacy-gateway

FROM build AS prod-deps
RUN npm prune --omit=dev \
  # npm nests a dependency here only on a version conflict
  && mkdir -p apps/uspacy-gateway/node_modules

FROM docker.io/library/node:22-bookworm-slim
WORKDIR /app
COPY --from=prod-deps /app/apps/uspacy-gateway/package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/uspacy-gateway/node_modules ./node_modules
COPY --from=build /app/apps/uspacy-gateway/dist ./dist
# node_modules/@support-copilot/uspacy-client is a workspace symlink to here
COPY --from=build /app/packages/uspacy-client/package.json ./packages/uspacy-client/
COPY --from=build /app/packages/uspacy-client/dist ./packages/uspacy-client/dist
ENV NODE_ENV=production
USER node
# exec form: node is PID 1 under `init`, so SIGTERM reaches it directly
CMD ["node", "dist/main.js"]

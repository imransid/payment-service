# syntax=docker/dockerfile:1

# Build stage: install every dependency, generate the Prisma client and compile TypeScript into dist/.
# It keeps the Prisma CLI, so docker compose also uses this stage to run migrations.
FROM node:24.22.1-alpine AS build
WORKDIR /app
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
# npm ci runs "postinstall: prisma generate", which needs the schema copied above.
RUN npm ci
COPY tsconfig.json tsconfig.build.json nest-cli.json ./
COPY src ./src
RUN npm run build

# Production dependencies only (no TypeScript, no Prisma CLI, no test tools).
FROM build AS prod-deps
RUN npm prune --omit=dev

# Runtime stage: compiled code and production dependencies.
FROM node:24.22.1-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
# package.json is needed at runtime: it marks the code as ES modules and holds the version.
COPY --from=build /app/package.json ./
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# The files stay owned by root, and the service runs as the image's built-in "node" user,
# so the service can read its own code but never change it.
USER node
EXPOSE 8086
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8086) + '/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"
CMD ["node", "dist/main.js"]

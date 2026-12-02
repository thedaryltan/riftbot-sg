# Build stage: toolchain for better-sqlite3 (needed only when no prebuilt binary matches the arch).
FROM node:22-slim AS build
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build \
 && npm prune --omit=dev

# Runtime stage: compiled output and production dependencies only.
FROM node:22-slim
ENV NODE_ENV=production DATA_DIR=/app/data
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY docker/entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod +x /usr/local/bin/entrypoint.sh && mkdir -p /app/data && chown -R node:node /app/data
VOLUME /app/data
# Runs as root only to fix data-dir ownership, then drops to node (see entrypoint.sh).
# The healthcheck stays root and opens the db read-only.
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
HEALTHCHECK --interval=5m --timeout=10s --start-period=30s CMD node dist/health.js
CMD ["node", "dist/main.js"]

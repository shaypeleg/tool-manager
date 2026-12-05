FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY tsconfig.json ./
COPY src ./src
COPY scripts ./scripts
COPY test ./test
COPY catalog ./catalog
RUN npm run build && npm prune --omit=dev --ignore-scripts

FROM node:24-bookworm-slim AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/src ./dist/src
COPY --from=build /app/dist/scripts/development.js /app/dist/scripts/model-setup.js ./dist/scripts/
COPY --from=build /app/dist/catalog ./dist/catalog
COPY examples ./examples
COPY web ./web
USER root
RUN install -d -m 0700 -o node -g node /var/lib/tool-registry
USER node
EXPOSE 8080 8443 8444
ENTRYPOINT ["node", "dist/scripts/development.js"]
CMD ["--help"]

FROM runtime AS mcp
USER root
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /var/lib/tool-manager
COPY --from=build /app/dist/scripts/start-mcp.js /app/dist/scripts/start-mcp.js
USER node
WORKDIR /var/lib/tool-manager
ENTRYPOINT ["node", "/app/dist/scripts/start-mcp.js"]
CMD []

FROM runtime AS default-runtime

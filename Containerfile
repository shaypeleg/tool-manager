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

FROM node:24-bookworm-slim
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist/src ./dist/src
COPY --from=build /app/dist/scripts/development.js /app/dist/scripts/model-setup.js ./dist/scripts/
COPY --from=build /app/dist/catalog ./dist/catalog
COPY examples ./examples
COPY web ./web
USER node
EXPOSE 8080 8443 8444
ENTRYPOINT ["node", "dist/scripts/development.js"]
CMD ["--help"]

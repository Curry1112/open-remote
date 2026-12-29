FROM node:24.14.1-bookworm-slim AS build
WORKDIR /app
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1
COPY . .
RUN npm ci --workspace @open-remote/server --include-workspace-root --ignore-scripts \
    && npm run build:server \
    && npm ci --workspace @open-remote/server --omit=dev --ignore-scripts

FROM node:24.14.1-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8787 \
    DATABASE_PATH=/data/open-remote.sqlite
RUN mkdir /data && chown node:node /data
COPY --from=build /app/package.json ./package.json
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/apps/server/dist ./apps/server/dist
USER node
EXPOSE 8787
CMD ["node", "apps/server/dist/main.js"]

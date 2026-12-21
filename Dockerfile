# ---------- build stage: install dependencies and build the web app ----------
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
COPY web/scripts web/scripts
RUN npm ci --no-audit --no-fund
COPY . .
# 8th Wall dist (node_modules/@8thwall/engine/dist) and vendored MindAR bundles
# (web/vendor/mindar) must be in web/public/external before `vite build` copies
# web/public into web/dist. web/public/external is dockerignored, so the copy
# done by the postinstall script during `npm ci` (before web/vendor existed)
# has to be repeated here.
RUN node web/scripts/copy-engine.mjs && npm run build -w web

# ---------- runtime stage ----------
FROM node:22-bookworm-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATA_DIR=/app/data \
    WEB_DIST=/app/web/dist
COPY package.json package-lock.json ./
COPY server/package.json server/package.json
COPY web/package.json web/package.json
COPY web/scripts web/scripts
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=build /app/web/dist ./web/dist
COPY --from=build /app/server/src ./server/src
COPY --from=build /app/scripts ./scripts
RUN mkdir -p /app/data && chown -R node:node /app
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/src/index.js"]

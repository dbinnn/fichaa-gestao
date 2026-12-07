# syntax=docker/dockerfile:1
FROM node:24-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --include=dev
COPY tsconfig.json tsconfig.server.json vite.config.ts index.html ./
COPY src ./src
COPY server ./server
COPY shared ./shared
COPY scripts ./scripts
COPY public ./public
COPY assets ./assets
# Browser configuration is loaded at runtime. No administrative build arguments.
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim AS production
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-por \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV NODE_ENV=production PORT=10000
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/build ./build
COPY --from=build --chown=node:node /app/dist ./dist
COPY --from=build --chown=node:node /app/public ./public
COPY --from=build --chown=node:node /app/assets ./assets
COPY --chown=node:node supabase/migrations ./supabase/migrations
COPY --chown=node:node data/importacoes/empresas-exemplo.json ./data/importacoes/empresas-exemplo.json
COPY --chown=node:node scripts/start-render.sh ./start-render.sh
USER node
EXPOSE 10000
CMD ["sh", "./start-render.sh"]

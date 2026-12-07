FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig*.json eslint.config.mjs ./
COPY lib ./lib
COPY scripts ./scripts
COPY src ./src
RUN npm run build && npm prune --omit=dev
RUN find scripts -name '*.cjs' -exec cp --parents {} dist/ \;

FROM node:22-bookworm-slim
RUN apt-get update && apt-get upgrade -y --no-install-recommends && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
RUN node node_modules/playwright/cli.js install --with-deps chromium
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
COPY config ./config
COPY public ./public
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \\
    && ! command -v npm && ! command -v npx \\
    && mkdir -p /app/logs /app/data && chown -R node:node /app
USER node
CMD ["node", "dist/scripts/reply/api.js"]

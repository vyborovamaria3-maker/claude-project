FROM node:22-alpine AS deps
WORKDIR /app
COPY package*.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/bot/package.json apps/bot/package.json
COPY packages/shared/package.json packages/shared/package.json
COPY packages/bigint-safe packages/bigint-safe
COPY packages/braces-safe packages/braces-safe
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_WEB_URL
ARG NEXT_PUBLIC_TELEGRAM_BOT_USERNAME
ARG NEXT_PUBLIC_SOLANA_CLUSTER
ARG NEXT_PUBLIC_RPC_ENDPOINT
ARG NEXT_PUBLIC_TREASURY_WALLET
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_PUBLIC_WEB_URL=${NEXT_PUBLIC_WEB_URL} \
    NEXT_PUBLIC_TELEGRAM_BOT_USERNAME=${NEXT_PUBLIC_TELEGRAM_BOT_USERNAME} \
    NEXT_PUBLIC_SOLANA_CLUSTER=${NEXT_PUBLIC_SOLANA_CLUSTER} \
    NEXT_PUBLIC_RPC_ENDPOINT=${NEXT_PUBLIC_RPC_ENDPOINT} \
    NEXT_PUBLIC_TREASURY_WALLET=${NEXT_PUBLIC_TREASURY_WALLET}
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build -w @solsub/shared && npm run build -w @solsub/web

FROM node:22-alpine AS runner
RUN apk upgrade --no-cache libcrypto3 libssl3
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/apps/web/.next ./apps/web/.next
COPY --from=build /app/apps/web/public ./apps/web/public
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/bigint-safe ./packages/bigint-safe
COPY --from=build /app/packages/braces-safe ./packages/braces-safe
COPY --from=build /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY package*.json ./
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json
COPY apps/bot/package.json apps/bot/package.json
EXPOSE 3000
RUN npm prune --omit=dev \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
    && chown -R node:node /app
USER node
CMD ["node", "node_modules/next/dist/bin/next", "start", "apps/web", "-p", "3000"]

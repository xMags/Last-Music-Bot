FROM node:24-bookworm-slim AS deps
WORKDIR /app/apps/bot
COPY apps/bot/package.json ./
COPY apps/bot/package-lock.json ./
RUN npm ci

FROM deps AS build
COPY apps/bot/tsconfig.json ./
COPY apps/bot/src ./src
RUN npm run build

FROM node:24-bookworm-slim AS runtime
WORKDIR /app/apps/bot
ENV NODE_ENV=production

COPY apps/bot/package.json ./
COPY apps/bot/package-lock.json ./
RUN npm ci --omit=dev

COPY --from=build /app/apps/bot/dist ./dist
COPY dashboard /app/dashboard

CMD ["node", "dist/index.js"]

FROM node:24 AS deps

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS source
COPY . .
#ビルド時のためにダミーの情報にする
RUN MIGRATION_DATABASE_URL=postgresql://dummy:dummy@localhost:5432/dummy npx prisma generate

FROM source AS dev
CMD ["npm", "run", "dev"]

FROM source AS migrate
CMD ["sh", "-c", "npx prisma migrate deploy && npm run db:app-role"]

# TypeScript をコンパイルし、開発用の依存を外す
FROM source AS build
RUN npm run build && npm prune --omit=dev

# 本番用（最後に置き、target を省略したときの既定にする）
FROM node:24-slim AS prod
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
EXPOSE 3000
CMD ["node", "dist/index.js"]
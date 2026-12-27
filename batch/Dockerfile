FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS source
COPY . .

# 開発用（TypeScript のまま tsx で動かす）
FROM source AS dev
CMD ["npm", "run", "dev"]

# TypeScript をコンパイルし、開発用の依存を外す
FROM source AS build
RUN npm run build && npm prune --omit=dev

# 本番用（最後に置き、target を省略したときの既定にする）
FROM node:24-alpine AS prod
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
CMD ["node", "dist/index.js"]

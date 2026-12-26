# 依存の導入（全ステージ共通）
FROM node:24 AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM deps AS source
COPY . .

# 開発用（Vite の開発サーバ。外部からアクセスできるように --host を付ける）
FROM source AS dev
CMD ["npm", "run", "dev", "--", "--host"]

# 静的ファイルのビルド。API の URL は JS に埋め込まれるので、ビルド時に渡す（公開される値。秘密情報は渡さない）
FROM source AS build
ARG VITE_API_BASE_URL
RUN test -n "$VITE_API_BASE_URL" || { echo "VITE_API_BASE_URL is required" >&2; exit 1; }
RUN npm run build

# 本番用（Caddy で配信する。Caddyfile は docker-compose.prod.yml でマウントする）
FROM caddy:2-alpine AS prod
COPY --from=build /app/dist /srv

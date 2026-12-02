# ビルドコンテキストはリポジトリルート（go.mod/go.sum をルートで共有しているため）
FROM golang:1.27-alpine AS builder
WORKDIR /app
COPY go.mod go.sum ./
RUN go mod download
COPY mcp-server/ ./mcp-server/
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /mcp-server ./mcp-server

FROM alpine:3.20
RUN apk add --no-cache ca-certificates && adduser -D -H -u 10001 app
COPY --from=builder /mcp-server /mcp-server
USER app
EXPOSE 8081
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:8081/healthz || exit 1
CMD ["/mcp-server"]

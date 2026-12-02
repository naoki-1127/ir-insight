// Package server は mcp-server の HTTP ルーティングを組み立てる。
package server

import (
	"log/slog"
	"net/http"

	sdkauth "github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
	"github.com/modelcontextprotocol/go-sdk/oauthex"

	"irinsight/mcp-server/internal/auth"
	"irinsight/mcp-server/internal/backend"
	"irinsight/mcp-server/internal/config"
	"irinsight/mcp-server/internal/tools"
)

// Backend は server が使う backend 内部 API（API キーの照合とツール用）。
type Backend interface {
	auth.APIKeyVerifier
	tools.Backend
}

var _ Backend = (*backend.Client)(nil)

// New は次のルートを持つ HTTP ハンドラを返す。
//   - POST /mcp：MCP（Streamable HTTP、ステートレス）。Bearer トークン必須
//   - GET  /.well-known/oauth-protected-resource（と /mcp 付きのパス）：PRM（RFC 9728）
//   - GET  /healthz：死活監視
func New(cfg *config.Config, b Backend, logger *slog.Logger) http.Handler {
	mcpServer := mcp.NewServer(&mcp.Implementation{Name: "ir-insight", Title: "IR Insight", Version: "1.0.0"}, &mcp.ServerOptions{
		Logger: logger,
	})
	mcpServer.AddReceivingMiddleware(auth.MCPMiddleware(logger))
	tools.Register(mcpServer, b, logger)

	mcpHandler := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return mcpServer }, &mcp.StreamableHTTPOptions{
		Stateless: true,
		Logger:    logger,
	})
	requireAuth := auth.RequireBearerToken(auth.NewTokenVerifier(b, logger), cfg.ResourceMetadataURL())

	prm := sdkauth.ProtectedResourceMetadataHandler(protectedResourceMetadata(cfg))

	mux := http.NewServeMux()
	mux.Handle("/mcp", requireAuth(mcpHandler))
	// RFC 9728 §3.1：リソースにパスがある場合、クライアントはパスを後ろに付けた URL も探す
	mux.Handle("/.well-known/oauth-protected-resource", prm)
	mux.Handle("/.well-known/oauth-protected-resource/mcp", prm)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain")
		_, _ = w.Write([]byte("ok"))
	})
	return mux
}

func protectedResourceMetadata(cfg *config.Config) *oauthex.ProtectedResourceMetadata {
	m := &oauthex.ProtectedResourceMetadata{
		Resource:               cfg.ResourceURL(),
		ResourceName:           "IR Insight",
		BearerMethodsSupported: []string{"header"},
		ScopesSupported:        []string{"companies:read", "companies:write"},
	}
	if cfg.AuthModeEnabled(config.AuthModeOAuth) && cfg.OIDCIssuer != "" {
		m.AuthorizationServers = []string{cfg.OIDCIssuer}
	}
	return m
}

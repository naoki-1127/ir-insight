// mcp-server は IR Insight のリモート MCP サーバ（Streamable HTTP）。
// 認証して Principal を作り、backend の内部 API を呼んで MCP の応答に整形する。
package main

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"irinsight/mcp-server/internal/backend"
	"irinsight/mcp-server/internal/config"
	"irinsight/mcp-server/internal/server"
)

func main() {
	cfg, err := config.Load()
	if err != nil {
		slog.Error("invalid config", "err", err)
		os.Exit(1)
	}
	logger := newLogger(cfg.LogFormat)

	handler := server.New(cfg, backend.New(cfg.BackendURL, cfg.InternalAPISecret), logger)
	srv := &http.Server{
		Addr:              cfg.ListenAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       120 * time.Second,
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	go func() {
		logger.Info("mcp-server listening", "addr", cfg.ListenAddr, "public_url", cfg.PublicURL, "env", cfg.AppEnv, "auth_modes", cfg.AuthModes)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			logger.Error("server error", "err", err)
			os.Exit(1)
		}
	}()

	<-ctx.Done()
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		logger.Error("shutdown error", "err", err)
	}
}

func newLogger(format string) *slog.Logger {
	var h slog.Handler
	if format == "json" {
		h = slog.NewJSONHandler(os.Stdout, nil)
	} else {
		h = slog.NewTextHandler(os.Stdout, nil)
	}
	l := slog.New(h).With("service", "mcp-server")
	slog.SetDefault(l)
	return l
}

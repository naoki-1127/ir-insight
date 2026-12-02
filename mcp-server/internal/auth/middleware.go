package auth

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	sdkauth "github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// ErrInvalidCredentials は資格情報（API キーなど）が無効・失効・期限切れのときに返す。
var ErrInvalidCredentials = errors.New("invalid credentials")

// APIKeyPrefix は API キーの接頭辞（ADR 0002）。これで始まらないトークンは backend に問い合わせない。
const APIKeyPrefix = "iri_"

// APIKeyVerifier は API キーを照合して Principal を返す（backend の内部 API）。
// 無効なキーには ErrInvalidCredentials を wrap したエラーを返す。
type APIKeyVerifier interface {
	VerifyAPIKey(ctx context.Context, apiKey string) (Principal, error)
}

// NewTokenVerifier は Bearer トークンを検証する SDK 用の TokenVerifier を作る。
// 現状は API キーだけに対応する。OAuth（フェーズ 4）はここに JWT の分岐を足す。
func NewTokenVerifier(apiKeys APIKeyVerifier, logger *slog.Logger) sdkauth.TokenVerifier {
	return func(ctx context.Context, token string, _ *http.Request) (*sdkauth.TokenInfo, error) {
		if !strings.HasPrefix(token, APIKeyPrefix) {
			return nil, fmt.Errorf("%w: unsupported token", sdkauth.ErrInvalidToken)
		}
		p, err := apiKeys.VerifyAPIKey(ctx, token)
		if errors.Is(err, ErrInvalidCredentials) {
			return nil, fmt.Errorf("%w: invalid api key", sdkauth.ErrInvalidToken)
		}
		if err != nil {
			// 応答の本文には内部の詳細を出さない（SDK は err.Error() をそのまま返す）
			logger.ErrorContext(ctx, "api key verification failed", "err", err)
			return nil, errors.New("authentication is temporarily unavailable")
		}
		return &sdkauth.TokenInfo{UserID: p.UserID, Scopes: p.Scopes}, nil
	}
}

// RequireBearerToken は /mcp を保護する HTTP ミドルウェア。
// 未認証なら 401 と WWW-Authenticate: Bearer resource_metadata="..." を返す。
func RequireBearerToken(verifier sdkauth.TokenVerifier, resourceMetadataURL string) func(http.Handler) http.Handler {
	return sdkauth.RequireBearerToken(verifier, &sdkauth.RequireBearerTokenOptions{
		ResourceMetadataURL: resourceMetadataURL,
		// API キーは期限なしで発行できる。期限・失効は backend が照合のたびに判定するので、
		// SDK の exp 必須チェックは外す。OAuth を足すときは、その verifier で exp を必ず検証すること。
		AllowMissingExpiration: true,
	})
}

// MCPMiddleware は MCP の各リクエストで、認証済みの TokenInfo から Principal を作って ctx に入れる。
// ツールのハンドラは PrincipalFrom(ctx) からのみユーザを取得する。
// ツール呼び出しは user_id 付きでログに残す。
func MCPMiddleware(logger *slog.Logger) mcp.Middleware {
	return func(next mcp.MethodHandler) mcp.MethodHandler {
		return func(ctx context.Context, method string, req mcp.Request) (mcp.Result, error) {
			var ti *sdkauth.TokenInfo
			if extra := req.GetExtra(); extra != nil {
				ti = extra.TokenInfo
			}
			p, ok := PrincipalFromTokenInfo(ti)
			if !ok {
				// /mcp は RequireBearerToken の内側にしか置かないので、ここに来るのは設定ミス
				return nil, errors.New("unauthenticated")
			}
			ctx = WithPrincipal(ctx, p)

			if method != "tools/call" {
				return next(ctx, method, req)
			}
			tool := ""
			if params, ok := req.GetParams().(*mcp.CallToolParamsRaw); ok {
				tool = params.Name
			}
			start := time.Now()
			res, err := next(ctx, method, req)
			attrs := []any{"user_id", p.UserID, "tool", tool, "duration_ms", time.Since(start).Milliseconds()}
			if err != nil {
				logger.WarnContext(ctx, "tool call failed", append(attrs, "err", err)...)
			} else if r, ok := res.(*mcp.CallToolResult); ok && r.IsError {
				logger.WarnContext(ctx, "tool call returned error", attrs...)
			} else {
				logger.InfoContext(ctx, "tool call", attrs...)
			}
			return res, err
		}
	}
}

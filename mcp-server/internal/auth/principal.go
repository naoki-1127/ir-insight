// Package auth は MCP リクエストの認証を行い、どの入口でも同じ Principal に正規化する。
package auth

import (
	"context"
	"slices"

	sdkauth "github.com/modelcontextprotocol/go-sdk/auth"
)

// Principal は認証済みの利用者。ユーザはここからのみ決め、ツールの引数では受け取らない。
type Principal struct {
	UserID string
	Scopes []string
}

func (p Principal) HasScope(s string) bool { return slices.Contains(p.Scopes, s) }

type principalKey struct{}

// WithPrincipal は ctx に Principal を格納する。
func WithPrincipal(ctx context.Context, p Principal) context.Context {
	return context.WithValue(ctx, principalKey{}, p)
}

// PrincipalFrom は ctx から Principal を取り出す。認証を通っていなければ ok=false。
func PrincipalFrom(ctx context.Context) (Principal, bool) {
	p, ok := ctx.Value(principalKey{}).(Principal)
	return p, ok && p.UserID != ""
}

// PrincipalFromTokenInfo は SDK の TokenInfo（RequireBearerToken が検証したもの）を Principal に変換する。
func PrincipalFromTokenInfo(ti *sdkauth.TokenInfo) (Principal, bool) {
	if ti == nil || ti.UserID == "" {
		return Principal{}, false
	}
	return Principal{UserID: ti.UserID, Scopes: slices.Clone(ti.Scopes)}, true
}

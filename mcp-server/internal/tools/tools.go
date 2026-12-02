// Package tools は MCP のツール定義とハンドラ。
// ユーザは必ず auth.PrincipalFrom(ctx) から決め、ツールの引数では受け取らない。
package tools

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"irinsight/mcp-server/internal/auth"
	"irinsight/mcp-server/internal/backend"
)

// Backend は tools が使う backend 内部 API。テストで差し替えられるようにインターフェースにしている。
type Backend interface {
	ListCompanies(ctx context.Context, p auth.Principal) ([]backend.WatchedCompany, error)
	RegisterCompany(ctx context.Context, p auth.Principal, ticker string) (backend.Company, error)
}

// Register はサーバにツールを登録する。
func Register(server *mcp.Server, b Backend, logger *slog.Logger) {
	h := &handlers{backend: b, logger: logger}
	mcp.AddTool(server, &mcp.Tool{
		Name:        "register_company",
		Description: "米国株のティッカーを指定して、自分のウォッチリストに銘柄を登録する。初めて登録された銘柄は、直近2年分の決算(8-K Item 2.02)の取得・要約が始まる。",
	}, h.registerCompany)
	mcp.AddTool(server, &mcp.Tool{
		Name:        "get_company",
		Description: "自分のウォッチリストに登録されている銘柄と、その決算の一覧を取得する。",
	}, h.getCompanies)
}

type handlers struct {
	backend Backend
	logger  *slog.Logger
}

type RegisterCompanyInput struct {
	Ticker string `json:"ticker" jsonschema:"US stock ticker symbol, e.g. ANET"`
}

type RegisterCompanyOutput struct {
	Company backend.Company `json:"company"`
}

func (h *handlers) registerCompany(ctx context.Context, _ *mcp.CallToolRequest, in RegisterCompanyInput) (*mcp.CallToolResult, RegisterCompanyOutput, error) {
	p, err := principal(ctx)
	if err != nil {
		return nil, RegisterCompanyOutput{}, err
	}
	ticker := strings.ToUpper(strings.TrimSpace(in.Ticker))
	if ticker == "" {
		return nil, RegisterCompanyOutput{}, errors.New("ticker is required")
	}
	c, err := h.backend.RegisterCompany(ctx, p, ticker)
	if err != nil {
		if errors.Is(err, backend.ErrNotFound) {
			return nil, RegisterCompanyOutput{}, fmt.Errorf("ticker %q was not found in the SEC company list", ticker)
		}
		return nil, RegisterCompanyOutput{}, h.toolError(ctx, p, err)
	}
	return nil, RegisterCompanyOutput{Company: c}, nil
}

type GetCompaniesOutput struct {
	Companies []backend.WatchedCompany `json:"companies"`
}

func (h *handlers) getCompanies(ctx context.Context, _ *mcp.CallToolRequest, _ struct{}) (*mcp.CallToolResult, GetCompaniesOutput, error) {
	p, err := principal(ctx)
	if err != nil {
		return nil, GetCompaniesOutput{}, err
	}
	cs, err := h.backend.ListCompanies(ctx, p)
	if err != nil {
		return nil, GetCompaniesOutput{}, h.toolError(ctx, p, err)
	}
	if cs == nil {
		cs = []backend.WatchedCompany{}
	}
	return nil, GetCompaniesOutput{Companies: cs}, nil
}

func principal(ctx context.Context) (auth.Principal, error) {
	p, ok := auth.PrincipalFrom(ctx)
	if !ok {
		return auth.Principal{}, errors.New("unauthenticated")
	}
	return p, nil
}

// toolError は backend のエラーを、モデルに見せてよい文言にする。内部の詳細はログにだけ残す。
func (h *handlers) toolError(ctx context.Context, p auth.Principal, err error) error {
	switch {
	case errors.Is(err, backend.ErrForbidden):
		return errors.New("this API key does not have the required scope")
	case errors.Is(err, backend.ErrUnauthorized):
		return errors.New("unauthenticated")
	}
	var apiErr *backend.APIError
	if errors.As(err, &apiErr) && apiErr.Status < 500 {
		return fmt.Errorf("request rejected: %s", apiErr.Message)
	}
	h.logger.ErrorContext(ctx, "backend call failed", "user_id", p.UserID, "err", err)
	return errors.New("internal error, please try again later")
}

// Package backend は backend の内部 API（/internal/*）のクライアント。
// 呼び出し元の認証は X-Internal-Secret、ユーザは Principal ヘッダ（X-User-Id / X-Scopes）で渡す（ADR 0002）。
package backend

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"irinsight/mcp-server/internal/auth"
)

var (
	// ErrUnauthorized は backend が 401 を返したとき（API キーが無効など）。
	ErrUnauthorized = errors.New("unauthorized")
	// ErrForbidden は backend が 403 を返したとき（スコープ不足）。
	ErrForbidden = errors.New("forbidden")
	// ErrNotFound は backend が 404 を返したとき。
	ErrNotFound = errors.New("not found")
)

// APIError は backend が 2xx 以外を返したときのエラー。Message は backend の {"error": "..."}。
type APIError struct {
	Status  int
	Message string
}

func (e *APIError) Error() string { return fmt.Sprintf("backend: %d %s", e.Status, e.Message) }

func (e *APIError) Unwrap() error {
	switch e.Status {
	case http.StatusUnauthorized:
		return ErrUnauthorized
	case http.StatusForbidden:
		return ErrForbidden
	case http.StatusNotFound:
		return ErrNotFound
	}
	return nil
}

type Client struct {
	baseURL string
	secret  string
	http    *http.Client
}

func New(baseURL, internalSecret string) *Client {
	return &Client{
		baseURL: strings.TrimRight(baseURL, "/"),
		secret:  internalSecret,
		http:    &http.Client{Timeout: 30 * time.Second},
	}
}

// Company は EDGAR の企業マスタの 1 件。
type Company struct {
	ID        string `json:"id"`
	CIK       string `json:"cik"`
	Ticker    string `json:"ticker"`
	Name      string `json:"name"`
	Market    string `json:"market,omitempty"`
	CreatedAt string `json:"createdAt,omitempty"`
}

// Document は銘柄の決算（8-K Item 2.02）1 件。
type Document struct {
	ID         string      `json:"id"`
	Title      string      `json:"title"`
	FileURL    string      `json:"fileUrl"`
	FiscalYear int         `json:"fiscalYear"`
	Quarter    *int        `json:"quarter"`
	PeriodType string      `json:"periodType"`
	Financials []Financial `json:"financials"`
}

// Financial は決算の数値。取れなかった項目は null。
type Financial struct {
	FiscalYear       int      `json:"fiscalYear"`
	FiscalQuarter    *int     `json:"fiscalQuarter"`
	PeriodType       string   `json:"periodType"`
	Revenue          *float64 `json:"revenue"`
	NetIncomeGaap    *float64 `json:"netIncomeGaap"`
	NetIncomeNonGaap *float64 `json:"netIncomeNonGaap"`
}

// WatchedCompany はウォッチ中の銘柄と、その決算の一覧。
type WatchedCompany struct {
	Company
	Documents []Document `json:"documents"`
}

// VerifyAPIKey は API キーを backend で照合し、Principal を返す。無効なら ErrUnauthorized。
func (c *Client) VerifyAPIKey(ctx context.Context, apiKey string) (auth.Principal, error) {
	var out struct {
		UserID string   `json:"userId"`
		Scopes []string `json:"scopes"`
	}
	if err := c.do(ctx, nil, http.MethodPost, "/internal/auth/api-key", map[string]string{"apiKey": apiKey}, &out); err != nil {
		if errors.Is(err, ErrUnauthorized) {
			return auth.Principal{}, fmt.Errorf("%w: %w", auth.ErrInvalidCredentials, err)
		}
		return auth.Principal{}, err
	}
	if out.UserID == "" {
		return auth.Principal{}, errors.New("backend: api key response has no userId")
	}
	return auth.Principal{UserID: out.UserID, Scopes: out.Scopes}, nil
}

// ListCompanies はウォッチ中の銘柄一覧を返す。
func (c *Client) ListCompanies(ctx context.Context, p auth.Principal) ([]WatchedCompany, error) {
	var out []WatchedCompany
	err := c.do(ctx, &p, http.MethodGet, "/internal/companies", nil, &out)
	return out, err
}

// SearchCompanies は EDGAR の企業一覧から検索する。
func (c *Client) SearchCompanies(ctx context.Context, p auth.Principal, q string) ([]Company, error) {
	var out []Company
	err := c.do(ctx, &p, http.MethodGet, "/internal/companies/search?q="+url.QueryEscape(q), nil, &out)
	return out, err
}

// RegisterCompany は ticker の銘柄をウォッチに登録する。実在の確認は backend が EDGAR で行う。
func (c *Client) RegisterCompany(ctx context.Context, p auth.Principal, ticker string) (Company, error) {
	var out struct {
		Company Company `json:"company"`
	}
	err := c.do(ctx, &p, http.MethodPost, "/internal/companies", map[string]string{"ticker": ticker}, &out)
	return out.Company, err
}

// do は内部 API を呼ぶ。p が nil のときは Principal ヘッダを付けない（API キー照合用）。
func (c *Client) do(ctx context.Context, p *auth.Principal, method, path string, body, out any) error {
	var reqBody io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reqBody = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, c.baseURL+path, reqBody)
	if err != nil {
		return err
	}
	req.Header.Set("X-Internal-Secret", c.secret)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if p != nil {
		if p.UserID == "" {
			return errors.New("backend: principal has no user id")
		}
		req.Header.Set("X-User-Id", p.UserID)
		req.Header.Set("X-Scopes", strings.Join(p.Scopes, ","))
	}

	res, err := c.http.Do(req)
	if err != nil {
		return fmt.Errorf("backend %s %s: %w", method, path, err)
	}
	defer res.Body.Close()

	b, err := io.ReadAll(io.LimitReader(res.Body, 10<<20))
	if err != nil {
		return err
	}
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		var e struct {
			Error string `json:"error"`
		}
		msg := ""
		if json.Unmarshal(b, &e) == nil {
			msg = e.Error
		}
		if msg == "" {
			msg = http.StatusText(res.StatusCode)
		}
		return &APIError{Status: res.StatusCode, Message: msg}
	}
	if out == nil {
		return nil
	}
	if err := json.Unmarshal(b, out); err != nil {
		return fmt.Errorf("backend %s %s: decode response: %w", method, path, err)
	}
	return nil
}

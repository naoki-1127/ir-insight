package server

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"irinsight/mcp-server/internal/auth"
	"irinsight/mcp-server/internal/backend"
	"irinsight/mcp-server/internal/config"
)

const publicURL = "https://mcp.example.com"

// fakeBackend は API キー → ユーザ、ユーザ → ウォッチ銘柄 を持つ backend の代わり。
type fakeBackend struct {
	keys      map[string]auth.Principal
	companies map[string][]backend.WatchedCompany
	verifyErr error
	// 最後に ListCompanies / RegisterCompany に渡された Principal
	gotPrincipal auth.Principal
}

func (f *fakeBackend) VerifyAPIKey(_ context.Context, key string) (auth.Principal, error) {
	if f.verifyErr != nil {
		return auth.Principal{}, f.verifyErr
	}
	p, ok := f.keys[key]
	if !ok {
		return auth.Principal{}, fmt.Errorf("%w: unknown key", auth.ErrInvalidCredentials)
	}
	return p, nil
}

func (f *fakeBackend) ListCompanies(_ context.Context, p auth.Principal) ([]backend.WatchedCompany, error) {
	f.gotPrincipal = p
	if !p.HasScope("companies:read") {
		return nil, &backend.APIError{Status: http.StatusForbidden, Message: "scope companies:read is required"}
	}
	return f.companies[p.UserID], nil
}

func (f *fakeBackend) RegisterCompany(_ context.Context, p auth.Principal, ticker string) (backend.Company, error) {
	f.gotPrincipal = p
	if ticker == "NOPE" {
		return backend.Company{}, &backend.APIError{Status: http.StatusNotFound, Message: "not found"}
	}
	return backend.Company{ID: "c-" + ticker, Ticker: ticker}, nil
}

const (
	keyA         = "iri_user-a-key"
	keyB         = "iri_user-b-key"
	keyWriteOnly = "iri_write-only"
)

func newTestServer(t *testing.T) (*httptest.Server, *fakeBackend) {
	t.Helper()
	fb := &fakeBackend{
		keys: map[string]auth.Principal{
			keyA:         {UserID: "user-a", Scopes: []string{"companies:read", "companies:write"}},
			keyB:         {UserID: "user-b", Scopes: []string{"companies:read", "companies:write"}},
			keyWriteOnly: {UserID: "user-a", Scopes: []string{"companies:write"}},
		},
		companies: map[string][]backend.WatchedCompany{
			"user-a": {{Company: backend.Company{ID: "1", Ticker: "ANET"}}},
			"user-b": {{Company: backend.Company{ID: "2", Ticker: "NVDA"}}},
		},
	}
	cfg := &config.Config{
		AppEnv:    config.EnvLocal,
		PublicURL: publicURL,
		AuthModes: []string{config.AuthModeAPIKey},
	}
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	ts := httptest.NewServer(New(cfg, fb, logger))
	t.Cleanup(ts.Close)
	return ts, fb
}

func postInitialize(t *testing.T, url, authz string) *http.Response {
	t.Helper()
	body := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}`
	req, _ := http.NewRequest(http.MethodPost, url+"/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json, text/event-stream")
	if authz != "" {
		req.Header.Set("Authorization", authz)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { res.Body.Close() })
	return res
}

func TestUnauthenticatedReturns401WithResourceMetadata(t *testing.T) {
	ts, _ := newTestServer(t)
	want := `Bearer resource_metadata="` + publicURL + `/.well-known/oauth-protected-resource"`

	for name, authz := range map[string]string{
		"no header":         "",
		"not bearer":        "Basic dXNlcjpwYXNz",
		"unknown api key":   "Bearer iri_does-not-exist",
		"unsupported token": "Bearer eyJhbGciOiJSUzI1NiJ9.e30.sig",
	} {
		t.Run(name, func(t *testing.T) {
			res := postInitialize(t, ts.URL, authz)
			if res.StatusCode != http.StatusUnauthorized {
				t.Fatalf("status = %d, want 401", res.StatusCode)
			}
			if got := res.Header.Get("WWW-Authenticate"); got != want {
				t.Fatalf("WWW-Authenticate = %q, want %q", got, want)
			}
		})
	}
}

func TestBackendFailureDoesNotLeakDetails(t *testing.T) {
	ts, fb := newTestServer(t)
	fb.verifyErr = errors.New("dial tcp backend:3000: connection refused")

	res := postInitialize(t, ts.URL, "Bearer "+keyA)
	if res.StatusCode != http.StatusInternalServerError {
		t.Fatalf("status = %d, want 500", res.StatusCode)
	}
	b, _ := io.ReadAll(res.Body)
	if strings.Contains(string(b), "backend:3000") {
		t.Fatalf("response leaks internal details: %q", b)
	}
}

func TestProtectedResourceMetadata(t *testing.T) {
	ts, _ := newTestServer(t)
	for _, path := range []string{"/.well-known/oauth-protected-resource", "/.well-known/oauth-protected-resource/mcp"} {
		res, err := http.Get(ts.URL + path)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		if res.StatusCode != http.StatusOK {
			t.Fatalf("%s: status = %d", path, res.StatusCode)
		}
		var m struct {
			Resource string `json:"resource"`
		}
		if err := json.NewDecoder(res.Body).Decode(&m); err != nil {
			t.Fatal(err)
		}
		if m.Resource != publicURL+"/mcp" {
			t.Fatalf("%s: resource = %q", path, m.Resource)
		}
	}
}

// bearerTransport はすべてのリクエストに Authorization ヘッダを付ける。
type bearerTransport struct{ token string }

func (b bearerTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return http.DefaultTransport.RoundTrip(r)
}

func connect(t *testing.T, url, key string) *mcp.ClientSession {
	t.Helper()
	client := mcp.NewClient(&mcp.Implementation{Name: "test", Version: "1"}, nil)
	cs, err := client.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint:   url + "/mcp",
		HTTPClient: &http.Client{Transport: bearerTransport{token: key}},
	}, nil)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { cs.Close() })
	return cs
}

func callGetCompany(t *testing.T, cs *mcp.ClientSession) *mcp.CallToolResult {
	t.Helper()
	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "get_company", Arguments: map[string]any{}})
	if err != nil {
		t.Fatal(err)
	}
	return res
}

func TestToolsUsePrincipalFromAPIKey(t *testing.T) {
	ts, fb := newTestServer(t)

	for key, wantTicker := range map[string]string{keyA: "ANET", keyB: "NVDA"} {
		res := callGetCompany(t, connect(t, ts.URL, key))
		if res.IsError {
			t.Fatalf("%s: tool error: %+v", key, res.Content)
		}
		b, _ := json.Marshal(res.StructuredContent)
		if !strings.Contains(string(b), wantTicker) {
			t.Fatalf("%s: got %s, want ticker %s", key, b, wantTicker)
		}
		if want := fb.keys[key].UserID; fb.gotPrincipal.UserID != want {
			t.Fatalf("%s: backend got user %q, want %q", key, fb.gotPrincipal.UserID, want)
		}
	}
}

func TestToolScopeErrorIsReported(t *testing.T) {
	ts, _ := newTestServer(t)
	res := callGetCompany(t, connect(t, ts.URL, keyWriteOnly))
	if !res.IsError {
		t.Fatal("want tool error for missing scope")
	}
	text := res.Content[0].(*mcp.TextContent).Text
	if !strings.Contains(text, "scope") {
		t.Fatalf("error text = %q", text)
	}
}

func TestRegisterCompanyNormalizesTicker(t *testing.T) {
	ts, fb := newTestServer(t)
	cs := connect(t, ts.URL, keyB)
	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "register_company", Arguments: map[string]any{"ticker": " anet "}})
	if err != nil {
		t.Fatal(err)
	}
	if res.IsError {
		t.Fatalf("tool error: %+v", res.Content)
	}
	if fb.gotPrincipal.UserID != "user-b" {
		t.Fatalf("backend got user %q", fb.gotPrincipal.UserID)
	}
	b, _ := json.Marshal(res.StructuredContent)
	if !strings.Contains(string(b), `"ticker":"ANET"`) {
		t.Fatalf("got %s", b)
	}

	res, err = cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "register_company", Arguments: map[string]any{"ticker": "nope"}})
	if err != nil {
		t.Fatal(err)
	}
	if !res.IsError {
		t.Fatal("want tool error for unknown ticker")
	}
}

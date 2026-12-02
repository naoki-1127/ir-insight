package backend

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"irinsight/mcp-server/internal/auth"
)

func TestClientSendsInternalSecretAndPrincipal(t *testing.T) {
	var got http.Header
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got = r.Header.Clone()
		if r.URL.Path != "/internal/companies" {
			t.Errorf("path = %s", r.URL.Path)
		}
		_ = json.NewEncoder(w).Encode([]map[string]any{{"id": "1", "ticker": "ANET", "documents": []map[string]any{{"id": "d", "fiscalYear": 2026, "quarter": nil, "financials": []any{}}}}})
	}))
	defer ts.Close()

	c := New(ts.URL+"/", "s3cret")
	cs, err := c.ListCompanies(context.Background(), auth.Principal{UserID: "user-a", Scopes: []string{"companies:read", "companies:write"}})
	if err != nil {
		t.Fatal(err)
	}
	if len(cs) != 1 || cs[0].Ticker != "ANET" || cs[0].Documents[0].Quarter != nil {
		t.Fatalf("companies = %+v", cs)
	}
	if got.Get("X-Internal-Secret") != "s3cret" || got.Get("X-User-Id") != "user-a" || got.Get("X-Scopes") != "companies:read,companies:write" {
		t.Fatalf("headers = %v", got)
	}
}

func TestVerifyAPIKey(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-User-Id") != "" {
			t.Error("api key lookup must not send a principal")
		}
		var body struct{ APIKey string }
		_ = json.NewDecoder(r.Body).Decode(&body)
		switch body.APIKey {
		case "iri_ok":
			_ = json.NewEncoder(w).Encode(map[string]any{"userId": "user-a", "scopes": []string{"companies:read"}})
		case "iri_down":
			w.WriteHeader(http.StatusInternalServerError)
		default:
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":"invalid api key"}`))
		}
	}))
	defer ts.Close()
	c := New(ts.URL, "s")

	p, err := c.VerifyAPIKey(context.Background(), "iri_ok")
	if err != nil || p.UserID != "user-a" {
		t.Fatalf("p = %+v, err = %v", p, err)
	}
	if _, err := c.VerifyAPIKey(context.Background(), "iri_bad"); !errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("invalid key err = %v", err)
	}
	if _, err := c.VerifyAPIKey(context.Background(), "iri_down"); err == nil || errors.Is(err, auth.ErrInvalidCredentials) {
		t.Fatalf("backend failure must not look like invalid credentials: %v", err)
	}
}

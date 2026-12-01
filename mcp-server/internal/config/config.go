// Package config は環境変数から mcp-server の設定を読み込む。
// 必須項目が欠けていたり値が不正なら、起動時にエラーにする（fail fast）。
package config

import (
	"errors"
	"fmt"
	"net/url"
	"os"
	"slices"
	"strings"
)

const (
	EnvLocal = "local"
	EnvProd  = "prod"

	AuthModeAPIKey = "apikey"
	AuthModeOAuth  = "oauth"
)

type Config struct {
	AppEnv            string
	ListenAddr        string
	PublicURL         string // 末尾の "/" は取り除く
	BackendURL        string // 末尾の "/" は取り除く
	InternalAPISecret string
	AuthModes         []string
	OIDCIssuer        string
	OIDCAudience      string
	LogFormat         string // "text" | "json"
}

// ResourceURL は MCP エンドポイントの URL。PRM の resource と OAuth の audience に使う。
func (c *Config) ResourceURL() string { return c.PublicURL + "/mcp" }

// ResourceMetadataURL は Protected Resource Metadata（RFC 9728）の URL。
func (c *Config) ResourceMetadataURL() string {
	return c.PublicURL + "/.well-known/oauth-protected-resource"
}

func (c *Config) AuthModeEnabled(mode string) bool { return slices.Contains(c.AuthModes, mode) }

// Load は os.Getenv から設定を読み込む。
func Load() (*Config, error) { return load(os.Getenv) }

func load(getenv func(string) string) (*Config, error) {
	get := func(k string) string { return strings.TrimSpace(getenv(k)) }
	var errs []error
	required := func(k string) string {
		v := get(k)
		if v == "" {
			errs = append(errs, fmt.Errorf("%s is required", k))
		}
		return v
	}

	c := &Config{
		AppEnv:            required("APP_ENV"),
		ListenAddr:        get("LISTEN_ADDR"),
		PublicURL:         strings.TrimRight(required("PUBLIC_URL"), "/"),
		BackendURL:        strings.TrimRight(required("BACKEND_URL"), "/"),
		InternalAPISecret: required("INTERNAL_API_SECRET"),
		OIDCIssuer:        get("OIDC_ISSUER"),
		OIDCAudience:      get("OIDC_AUDIENCE"),
		LogFormat:         get("LOG_FORMAT"),
	}
	if c.ListenAddr == "" {
		c.ListenAddr = ":8081"
	}
	if c.LogFormat == "" {
		c.LogFormat = "text"
	}

	if c.AppEnv != "" && c.AppEnv != EnvLocal && c.AppEnv != EnvProd {
		errs = append(errs, fmt.Errorf("APP_ENV must be %q or %q: %q", EnvLocal, EnvProd, c.AppEnv))
	}
	if c.LogFormat != "text" && c.LogFormat != "json" {
		errs = append(errs, fmt.Errorf("LOG_FORMAT must be \"text\" or \"json\": %q", c.LogFormat))
	}
	if c.PublicURL != "" {
		if err := validateURL(c.PublicURL); err != nil {
			errs = append(errs, fmt.Errorf("PUBLIC_URL: %w", err))
		} else if c.AppEnv == EnvProd && !strings.HasPrefix(c.PublicURL, "https://") {
			errs = append(errs, errors.New("PUBLIC_URL must use https in prod"))
		}
	}
	if c.BackendURL != "" {
		if err := validateURL(c.BackendURL); err != nil {
			errs = append(errs, fmt.Errorf("BACKEND_URL: %w", err))
		}
	}
	if c.AppEnv == EnvProd && len(c.InternalAPISecret) < 32 {
		errs = append(errs, errors.New("INTERNAL_API_SECRET must be at least 32 characters in prod"))
	}

	for _, m := range strings.Split(required("AUTH_MODES"), ",") {
		m = strings.TrimSpace(m)
		if m == "" || slices.Contains(c.AuthModes, m) {
			continue
		}
		c.AuthModes = append(c.AuthModes, m)
	}
	for _, m := range c.AuthModes {
		switch m {
		case AuthModeAPIKey:
		case AuthModeOAuth:
			// フェーズ 4 で実装する。設定だけ有効にして、検証なしで通ってしまうことがないように落とす
			errs = append(errs, errors.New("AUTH_MODES: oauth is not implemented yet"))
		default:
			errs = append(errs, fmt.Errorf("AUTH_MODES: unknown mode %q", m))
		}
	}

	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return c, nil
}

func validateURL(s string) error {
	u, err := url.Parse(s)
	if err != nil {
		return err
	}
	if (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		return fmt.Errorf("must be an absolute http(s) URL: %q", s)
	}
	if u.Path != "" || u.RawQuery != "" || u.Fragment != "" {
		return fmt.Errorf("must not have a path, query or fragment: %q", s)
	}
	return nil
}

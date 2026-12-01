package config

import (
	"strings"
	"testing"
)

func env(over map[string]string) func(string) string {
	base := map[string]string{
		"APP_ENV":             "local",
		"PUBLIC_URL":          "http://localhost:8081/",
		"BACKEND_URL":         "http://backend:3000",
		"INTERNAL_API_SECRET": "secret",
		"AUTH_MODES":          "apikey",
	}
	for k, v := range over {
		base[k] = v
	}
	return func(k string) string { return base[k] }
}

func TestLoadDefaults(t *testing.T) {
	c, err := load(env(nil))
	if err != nil {
		t.Fatal(err)
	}
	if c.ListenAddr != ":8081" || c.LogFormat != "text" {
		t.Fatalf("defaults: %+v", c)
	}
	if c.ResourceURL() != "http://localhost:8081/mcp" {
		t.Fatalf("ResourceURL = %q", c.ResourceURL())
	}
	if c.ResourceMetadataURL() != "http://localhost:8081/.well-known/oauth-protected-resource" {
		t.Fatalf("ResourceMetadataURL = %q", c.ResourceMetadataURL())
	}
}

func TestLoadErrors(t *testing.T) {
	long := strings.Repeat("x", 32)
	cases := map[string]struct {
		over map[string]string
		want string
	}{
		"missing secret":     {map[string]string{"INTERNAL_API_SECRET": ""}, "INTERNAL_API_SECRET is required"},
		"missing auth modes": {map[string]string{"AUTH_MODES": ""}, "AUTH_MODES is required"},
		"bad env":            {map[string]string{"APP_ENV": "dev"}, "APP_ENV must be"},
		"unknown auth mode":  {map[string]string{"AUTH_MODES": "apikey,none"}, `unknown mode "none"`},
		"oauth not yet":      {map[string]string{"AUTH_MODES": "apikey,oauth"}, "oauth is not implemented"},
		"public url path":    {map[string]string{"PUBLIC_URL": "http://localhost:8081/mcp"}, "must not have a path"},
		"prod http":          {map[string]string{"APP_ENV": "prod", "INTERNAL_API_SECRET": long}, "must use https"},
		"prod short secret":  {map[string]string{"APP_ENV": "prod", "PUBLIC_URL": "https://mcp.example.com"}, "at least 32"},
		"bad log format":     {map[string]string{"LOG_FORMAT": "xml"}, "LOG_FORMAT"},
	}
	for name, tc := range cases {
		t.Run(name, func(t *testing.T) {
			_, err := load(env(tc.over))
			if err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Fatalf("err = %v, want containing %q", err, tc.want)
			}
		})
	}
}

func TestLoadProd(t *testing.T) {
	_, err := load(env(map[string]string{
		"APP_ENV":             "prod",
		"PUBLIC_URL":          "https://mcp.example.com",
		"INTERNAL_API_SECRET": strings.Repeat("x", 32),
	}))
	if err != nil {
		t.Fatal(err)
	}
}

package desktopupdate

import (
	"crypto/sha256"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type testTransport func(*http.Request) (*http.Response, error)

func (f testTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func serve(t *testing.T, handler http.HandlerFunc) Client {
	t.Helper()
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	local, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	return Client{Transport: testTransport(func(req *http.Request) (*http.Response, error) {
		copy := req.Clone(req.Context())
		copy.Host = req.URL.Host
		copy.URL.Scheme = local.Scheme
		copy.URL.Host = local.Host
		return server.Client().Transport.RoundTrip(copy)
	})}
}

func TestCheck(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
		body   string
	}{
		{"unpublished", http.StatusNotFound, ""},
		{"server error", http.StatusBadGateway, ""},
		{"too large", http.StatusOK, strings.Repeat(" ", maxManifest+1)},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := serve(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Host != "karte.hacksick.com" || r.URL.Path != "/desktop/latest.json" {
					t.Errorf("unexpected manifest request: %s%s", r.Host, r.URL.Path)
				}
				w.WriteHeader(tc.status)
				_, _ = fmt.Fprint(w, tc.body)
			})
			_, err := client.Check(t.Context())
			if err == nil || errors.Is(err, ErrUnpublished) != (tc.status == http.StatusNotFound) {
				t.Errorf("Check error = %v", err)
			}
		})
	}

	release := exampleRelease()
	client := serve(t, func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(release)
	})
	got, err := client.Check(t.Context())
	if err != nil || got.Version != release.Version || Newer(got.Version, "v1.0.0") {
		t.Fatalf("Check returned %q, %v", got.Version, err)
	}
}

func TestDownload(t *testing.T) {
	const body = "archive bytes"
	for _, tc := range []struct {
		name        string
		body        string
		change      func(*Asset)
		wantMessage string
	}{
		{"verified", body, nil, ""},
		{"hash mismatch", body, func(a *Asset) { a.SHA256 = strings.Repeat("a", 64) }, "SHA-256"},
		{"too large", body + "!", nil, "サイズ"},
		{"too short", body[:len(body)-1], nil, "サイズ"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			client := serve(t, func(w http.ResponseWriter, _ *http.Request) {
				w.(http.Flusher).Flush() // Content-Length のない応答を流しながら検証する．
				_, _ = fmt.Fprint(w, tc.body)
			})
			asset := exampleRelease().Assets["linux-amd64"]
			asset.Size = int64(len(body))
			asset.SHA256 = fmt.Sprintf("%x", sha256.Sum256([]byte(body)))
			if tc.change != nil {
				tc.change(&asset)
			}
			dir := t.TempDir()
			previous := filepath.Join(dir, asset.Name)
			if err := os.WriteFile(previous, []byte("previous"), 0o600); err != nil {
				t.Fatal(err)
			}
			var downloaded int64
			result, err := client.Download(t.Context(), asset, dir, func(n int64) { downloaded = n })
			if tc.wantMessage != "" {
				if err == nil || !strings.Contains(err.Error(), tc.wantMessage) || result != "" {
					t.Fatalf("Download = %q, %v", result, err)
				}
				entries, err := os.ReadDir(dir)
				if err != nil || len(entries) != 1 || entries[0].Name() != asset.Name {
					t.Fatalf("files left after failure: %v, %v", entries, err)
				}
			} else {
				if err != nil || filepath.Base(result) != asset.Name || downloaded != asset.Size {
					t.Fatalf("Download = %q, %v, progress %d", result, err, downloaded)
				}
				data, err := os.ReadFile(result)
				if err != nil || string(data) != body {
					t.Fatalf("saved file = %q, %v", data, err)
				}
				entries, err := os.ReadDir(filepath.Dir(result))
				if err != nil || len(entries) != 1 {
					t.Fatalf("files after success: %v, %v", entries, err)
				}
			}
			if downloaded > asset.Size {
				t.Fatalf("wrote %d bytes but limit was %d", downloaded, asset.Size)
			}
			data, err := os.ReadFile(previous)
			if err != nil || string(data) != "previous" {
				t.Fatalf("previous file = %q, %v", data, err)
			}
		})
	}
}

func TestRedirects(t *testing.T) {
	const assetStart = "https://github.com/kirimine170/Karte/releases/download/v0.9.0/file.zip"
	for _, tc := range []struct {
		target string
		asset  bool
		ok     bool
	}{
		{"https://karte.hacksick.com/next", false, true},
		{"https://release-assets.githubusercontent.com/next?example=1", true, true},
		{"https://objects.githubusercontent.com/next", true, true},
		{"https://release-assets.githubusercontent.com/next", false, false},
		{"http://karte.hacksick.com/next", false, false},
		{"http://release-assets.githubusercontent.com/next", true, false},
		{"https://example.com/next", true, false},
		{"https://github.com/other/Karte/releases/next", true, false},
	} {
		t.Run(tc.target, func(t *testing.T) {
			client := serve(t, func(w http.ResponseWriter, r *http.Request) {
				if strings.HasSuffix(r.URL.Path, "/next") {
					if !tc.ok {
						t.Error("contacted a disallowed redirect")
					}
					if r.Referer() != "" {
						t.Error("sent a Referer on a redirect")
					}
					w.WriteHeader(http.StatusNoContent)
					return
				}
				http.Redirect(w, r, tc.target, http.StatusFound)
			})
			start := manifestURL
			if tc.asset {
				start = assetStart
			}
			resp, err := client.get(t.Context(), start, 0, tc.asset)
			if resp != nil {
				_ = resp.Body.Close()
			}
			if tc.ok != (err == nil) {
				t.Fatalf("redirect error = %v", err)
			}
		})
	}
}

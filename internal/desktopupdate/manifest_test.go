package desktopupdate

import (
	"encoding/json"
	"strings"
	"testing"
	"time"
)

func exampleRelease() Release {
	return Release{
		Schema:      1,
		Version:     "0.9.0-rc.2",
		Tag:         "v0.9.0-rc.2",
		Commit:      strings.Repeat("a", 40),
		PublishedAt: time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC),
		NotesURL:    "https://github.com/kirimine170/Karte/releases/tag/v0.9.0-rc.2",
		Assets: map[string]Asset{
			"linux-amd64": {Name: "Karte-linux-amd64.zip", URL: "https://karte.hacksick.com/archive.zip", Size: 100, SHA256: strings.Repeat("a", 64)},
		},
	}
}

func TestNewer(t *testing.T) {
	for _, tc := range []struct {
		candidate, current string
		want               bool
	}{
		{"0.9.0", "v0.9.0-rc.2", true},
		{"0.9.0-rc.10", "0.9.0-rc.2", true},
		{"0.9.0-rc.2", "0.9.0-rc.10", false},
		{"0.9.0-beta", "0.9.0-1", true},
		{"0.9.0-rc.2.beta", "0.9.0-rc.2", true},
		{"0.9.0-rc.2", "0.9.0", false},
		{"0.9.0", "0.9.0+new", false},
		{"0.9.0", "0.9.1", false},
		{"0.9.0", "0.0.0-dev+abc1234", true},
		{"0.9.0-rc.1", "0.0.0-dev", true},
		{"0.0.0-alpha", "0.0.0-dev", false},
		{"0.9", "0.0.0-dev", false},
		{"0.9.0-rc.01", "0.0.0-dev", false},
		{"0.9.0", "unknown", false},
	} {
		if got := Newer(tc.candidate, tc.current); got != tc.want {
			t.Errorf("Newer(%q, %q) = %t, want %t", tc.candidate, tc.current, got, tc.want)
		}
	}
}

func TestParseManifest(t *testing.T) {
	for _, tc := range []struct {
		name   string
		change func(*Release, *Asset)
	}{
		{"valid", nil},
		{"schema", func(r *Release, _ *Asset) { r.Schema++ }},
		{"semver", func(r *Release, _ *Asset) { r.Version, r.Tag = "0.9", "v0.9" }},
		{"tag mismatch", func(r *Release, _ *Asset) { r.Version = "0.9.0" }},
		{"missing commit", func(r *Release, _ *Asset) { r.Commit = "" }},
		{"missing publish date", func(r *Release, _ *Asset) { r.PublishedAt = time.Time{} }},
		{"missing hash", func(_ *Release, a *Asset) { a.SHA256 = "" }},
		{"invalid hash", func(_ *Release, a *Asset) { a.SHA256 = strings.Repeat("z", 64) }},
		{"short hash", func(_ *Release, a *Asset) { a.SHA256 = strings.Repeat("a", 63) }},
		{"missing size", func(_ *Release, a *Asset) { a.Size = 0 }},
		{"negative size", func(_ *Release, a *Asset) { a.Size = -1 }},
		{"oversize", func(_ *Release, a *Asset) { a.Size = maxAssetSize + 1 }},
		{"asset traversal", func(_ *Release, a *Asset) { a.Name = "../other.zip" }},
		{"asset HTTP", func(_ *Release, a *Asset) { a.URL = "http://karte.hacksick.com/archive.zip" }},
		{"asset other host", func(_ *Release, a *Asset) { a.URL = "https://example.com/archive.zip" }},
		{"notes other repository", func(r *Release, _ *Asset) { r.NotesURL = "https://github.com/other/Karte/releases/tag/v1.0.0" }},
	} {
		t.Run(tc.name, func(t *testing.T) {
			release := exampleRelease()
			asset := release.Assets["linux-amd64"]
			if tc.change != nil {
				tc.change(&release, &asset)
			}
			release.Assets["linux-amd64"] = asset
			raw, err := json.Marshal(release)
			if err != nil {
				t.Fatal(err)
			}
			_, err = parseManifest(raw)
			if (err == nil) != (tc.change == nil) {
				t.Fatalf("parseManifest error = %v", err)
			}
		})
	}
	for _, raw := range []string{`{"schema":`, `{} {}`, `null`} {
		if _, err := parseManifest([]byte(raw)); err == nil {
			t.Errorf("malformed manifest accepted: %q", raw)
		}
	}
}

func TestAllowedURL(t *testing.T) {
	for _, raw := range []string{
		"https://github.com/kirimine170/Karte/releases/../archive.zip",
		"https://github.com/kirimine170/Karte/releases/%2e%2e/archive.zip",
		"https://github.com/kirimine170/Karte/releases/%252e%252e/archive.zip",
		"https://github.com/kirimine170/Karte/releases/..%5carchive.zip",
		"https://github.com/kirimine170/Karte/releases-other/tag/v0.9.0",
		"https://github.com.evil.example/kirimine170/Karte/releases/tag/v0.9.0",
		"https://karte.hacksick.com@evil.example/file.zip",
		"https://evil@karte.hacksick.com/file.zip",
		"https://karte.hacksick.com:8443/file.zip",
		"https://objects.githubusercontent.com/file.zip",
		"file:///tmp/file.zip",
	} {
		if AllowedURL(raw) {
			t.Errorf("URL accepted: %q", raw)
		}
	}
	if !AllowedURL(exampleRelease().NotesURL) || !AllowedURL(manifestURL) {
		t.Fatal("release or manifest URL rejected")
	}
}

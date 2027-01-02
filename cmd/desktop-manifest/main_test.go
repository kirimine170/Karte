package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestWriteManifest(t *testing.T) {
	const repo = "kirimine170/Karte"
	const tag = "v0.9.0-rc.1"
	const commit = "abcdef0123456789abcdef0123456789abcdef01"
	const releaseURL = "https://github.com/" + repo + "/releases"

	dir := t.TempDir()
	wantAssets := make(map[string]asset)
	for platform, name := range map[string]string{
		"darwin-arm64":  "Karte-macOS-apple-silicon.zip",
		"darwin-amd64":  "Karte-macOS-intel.zip",
		"linux-amd64":   "Karte-linux-amd64.zip",
		"windows-amd64": "Karte-windows-amd64.zip",
	} {
		data := []byte(platform)
		if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
			t.Fatal(err)
		}
		wantAssets[platform] = asset{
			Name:   name,
			URL:    releaseURL + "/download/" + tag + "/" + name,
			SHA256: fmt.Sprintf("%x", sha256.Sum256(data)),
			Size:   int64(len(data)),
		}
	}

	publishedAt := time.Date(2027, 1, 2, 12, 0, 0, 0, time.FixedZone("JST", 9*60*60))
	if err := writeManifest(dir, tag, commit, repo, publishedAt); err != nil {
		t.Fatal(err)
	}
	read := func(name string) []byte {
		t.Helper()
		data, err := os.ReadFile(filepath.Join(dir, name))
		if err != nil {
			t.Fatal(err)
		}
		return data
	}
	var got struct {
		Schema      int    `json:"schema"`
		Version     string `json:"version"`
		Tag         string `json:"tag"`
		Commit      string `json:"commit"`
		PublishedAt string `json:"published_at"`
		NotesURL    string `json:"notes_url"`
		Assets      map[string]struct {
			Name   string `json:"name"`
			URL    string `json:"url"`
			SHA256 string `json:"sha256"`
			Size   int64  `json:"size"`
		} `json:"assets"`
	}
	if err := json.Unmarshal(read("latest.json"), &got); err != nil {
		t.Fatal(err)
	}
	if got.Schema != 1 || got.Version != "0.9.0-rc.1" || got.Tag != tag || got.Commit != commit ||
		got.PublishedAt != "2027-01-02T03:00:00Z" || got.NotesURL != releaseURL+"/tag/"+tag {
		t.Fatalf("unexpected release metadata: %+v", got)
	}
	if len(got.Assets) != len(wantAssets) {
		t.Fatalf("unexpected asset count: %d", len(got.Assets))
	}
	sums := strings.Split(strings.TrimSuffix(string(read("SHA256SUMS.txt")), "\n"), "\n")
	if len(sums) != len(wantAssets) {
		t.Fatalf("unexpected checksum count: %d", len(sums))
	}
	for platform, want := range wantAssets {
		if item := got.Assets[platform]; asset(item) != want {
			t.Errorf("%s = %+v, want %+v", platform, item, want)
		}
		if !slices.Contains(sums, want.SHA256+"  "+want.Name) {
			t.Errorf("checksum missing for %s", want.Name)
		}
	}
}

func TestWriteManifestRequiresAllArchives(t *testing.T) {
	dir := t.TempDir()
	err := writeManifest(dir, "v0.9.0", "abcdef0123456789abcdef0123456789abcdef01", "kirimine170/Karte", time.Now())
	if !os.IsNotExist(err) {
		t.Fatalf("missing ZIP error = %v", err)
	}
	for _, name := range []string{"latest.json", "SHA256SUMS.txt"} {
		if _, err := os.Stat(filepath.Join(dir, name)); !os.IsNotExist(err) {
			t.Errorf("found %s without all archives, stat error = %v", name, err)
		}
	}
}

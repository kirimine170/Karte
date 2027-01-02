package main

import (
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"karte/internal/buildinfo"
)

var archives = []struct{ platform, name string }{
	{"darwin-arm64", "Karte-macOS-apple-silicon.zip"},
	{"darwin-amd64", "Karte-macOS-intel.zip"},
	{"linux-amd64", "Karte-linux-amd64.zip"},
	{"windows-amd64", "Karte-windows-amd64.zip"},
}

var repoPattern = regexp.MustCompile(`^[A-Za-z0-9-]+/[A-Za-z0-9_.-]+$`)

type asset struct {
	Name   string `json:"name"`
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

type manifest struct {
	Schema      int              `json:"schema"`
	Version     string           `json:"version"`
	Tag         string           `json:"tag"`
	Commit      string           `json:"commit"`
	PublishedAt string           `json:"published_at"`
	NotesURL    string           `json:"notes_url"`
	Assets      map[string]asset `json:"assets"`
}

func main() {
	dir := flag.String("dir", "release-assets", "配布する ZIP を置いたディレクトリ")
	tag := flag.String("tag", "", "公開する版タグ")
	commit := flag.String("commit", "", "ビルドしたコミットの SHA")
	repo := flag.String("repo", "", "GitHub のリポジトリ（所有者/名前）")
	flag.Parse()

	if err := writeManifest(*dir, *tag, *commit, *repo, time.Now()); err != nil {
		log.Fatal(err)
	}
}

func writeManifest(dir, tag, commit, repo string, publishedAt time.Time) error {
	version, err := buildinfo.TagVersion(tag)
	if err != nil {
		return err
	}
	if !buildinfo.ValidCommit(commit) {
		return fmt.Errorf("コミット SHA は 40 桁の小文字の十六進数で指定してください")
	}
	if !repoPattern.MatchString(repo) {
		return fmt.Errorf("GitHub のリポジトリは所有者/名前の形で指定してください")
	}

	releases := "https://github.com/" + repo + "/releases"
	tagPath := url.PathEscape(tag)
	latest := manifest{
		Schema:      1,
		Version:     version,
		Tag:         tag,
		Commit:      commit,
		PublishedAt: publishedAt.UTC().Format(time.RFC3339),
		NotesURL:    releases + "/tag/" + tagPath,
		Assets:      make(map[string]asset, len(archives)),
	}
	var sums strings.Builder
	for _, archive := range archives {
		sum, size, err := checksum(filepath.Join(dir, archive.name))
		if err != nil {
			return err
		}
		latest.Assets[archive.platform] = asset{
			Name:   archive.name,
			URL:    releases + "/download/" + tagPath + "/" + url.PathEscape(archive.name),
			SHA256: sum,
			Size:   size,
		}
		fmt.Fprintf(&sums, "%s  %s\n", sum, archive.name)
	}

	data, err := json.MarshalIndent(latest, "", "  ")
	if err != nil {
		return err
	}
	if err := os.WriteFile(filepath.Join(dir, "SHA256SUMS.txt"), []byte(sums.String()), 0o644); err != nil {
		return err
	}
	return os.WriteFile(filepath.Join(dir, "latest.json"), append(data, '\n'), 0o644)
}

func checksum(path string) (string, int64, error) {
	file, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer file.Close()

	hash := sha256.New()
	size, err := io.Copy(hash, file)
	if err != nil {
		return "", 0, fmt.Errorf("%s の読み取りに失敗しました: %w", path, err)
	}
	if size == 0 {
		return "", 0, fmt.Errorf("%s が空です", path)
	}
	return fmt.Sprintf("%x", hash.Sum(nil)), size, nil
}

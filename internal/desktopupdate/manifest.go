package desktopupdate

import (
	"encoding/json"
	"errors"
	"net/url"
	"path"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"karte/internal/buildinfo"

	"golang.org/x/mod/semver"
)

const maxAssetSize = 2 << 30

var (
	zipName   = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}\.zip$`)
	sha256Hex = regexp.MustCompile(`^[0-9a-f]{64}$`)
)

type Release struct {
	Schema      int              `json:"schema"`
	Version     string           `json:"version"`
	Tag         string           `json:"tag"`
	Commit      string           `json:"commit"`
	PublishedAt time.Time        `json:"published_at"`
	NotesURL    string           `json:"notes_url"`
	Assets      map[string]Asset `json:"assets"`
}

type Asset struct {
	Name   string `json:"name"`
	URL    string `json:"url"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// Newer はビルド情報を除いた semver の順序で版を比べる．
func Newer(candidate, current string) bool {
	next := "v" + candidate
	if _, err := buildinfo.TagVersion(next); err != nil {
		return false
	}
	current = "v" + strings.TrimPrefix(current, "v")
	if _, err := buildinfo.TagVersion(current); err != nil {
		return false
	}
	return semver.Compare(next, current) > 0
}

func parseManifest(data []byte) (Release, error) {
	var release Release
	if err := json.Unmarshal(data, &release); err != nil {
		return Release{}, errors.New("配布情報の JSON が壊れています．")
	}
	if err := release.Validate(); err != nil {
		return Release{}, err
	}
	return release, nil
}

// Validate は保存した配布情報が，配信元から受け取ったときと同じ条件を満たすか確かめる．
func (release Release) Validate() error {
	if release.Schema != 1 {
		return errors.New("配布情報の形式に対応していません．")
	}
	version, err := buildinfo.TagVersion(release.Tag)
	if err != nil || version != release.Version {
		return errors.New("配布情報の版番号が不正です．")
	}
	if !buildinfo.ValidCommit(release.Commit) || release.PublishedAt.IsZero() {
		return errors.New("配布情報のコミットまたは公開日が不正です．")
	}
	if !AllowedURL(release.NotesURL) {
		return errors.New("リリースノートの URL が不正です．")
	}
	if len(release.Assets) == 0 {
		return errors.New("配布ファイルがありません．")
	}
	for _, asset := range release.Assets {
		if err := asset.validate(); err != nil {
			return err
		}
	}
	return nil
}

func (a Asset) validate() error {
	if !zipName.MatchString(a.Name) || !filepath.IsLocal(a.Name) {
		return errors.New("配布ファイルの名前が不正です．")
	}
	if !sha256Hex.MatchString(a.SHA256) {
		return errors.New("配布ファイルの SHA-256 が不正です．")
	}
	if a.Size <= 0 || a.Size > maxAssetSize {
		return errors.New("配布ファイルのサイズが不正です．")
	}
	if !AllowedURL(a.URL) {
		return errors.New("配布ファイルの URL が不正です．")
	}
	return nil
}

func AllowedURL(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && allowedURL(u, false)
}

func allowedURL(u *url.URL, assetRedirect bool) bool {
	if u.Scheme != "https" || u.User != nil || u.Fragment != "" ||
		strings.ContainsAny(u.Path, "\\\r\n\t\x00") {
		return false
	}
	switch strings.ToLower(u.Host) {
	case "karte.hacksick.com":
		return true
	case "github.com":
		const prefix = "/kirimine170/Karte/releases/"
		return strings.HasPrefix(u.EscapedPath(), prefix) && path.Clean(u.Path) == strings.TrimSuffix(u.Path, "/") && !strings.Contains(u.Path, "%")
	case "release-assets.githubusercontent.com", "objects.githubusercontent.com":
		return assetRedirect
	default:
		return false
	}
}

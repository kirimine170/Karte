package main

import (
	"archive/zip"
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image"
	_ "image/png"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"

	"github.com/kirimine170/KarteRenderer/instagram"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	_ "golang.org/x/image/webp"
)

const (
	postLabProjectFile = "karte-instagram.postlab.zip"
	postLabDraftEntry  = "draft.json"
	maxPostLabSources  = 48 << 20
	maxPostLabArchive  = maxPostLabSources + instagram.MaxDraftBytes + (128 << 10)
)

var postLabOpenDialog = runtime.OpenFileDialog

type InstagramDraftPhoto struct {
	Name string `json:"name"`
	MIME string `json:"mime"`
	Data string `json:"data"`
}

type InstagramDraftFile struct {
	Name      string                `json:"name"`
	DraftJSON string                `json:"draftJSON"`
	Photos    []InstagramDraftPhoto `json:"photos,omitempty"`
}

func (a *App) SaveInstagramProject(name, draftJSON string, sources []string) (string, error) {
	if a.ctx == nil {
		return "", fmt.Errorf("アプリの準備ができていません．")
	}
	archive, err := packInstagramProject(draftJSON, sources)
	if err != nil {
		return "", err
	}
	name = path.Base(strings.ReplaceAll(name, "\\", "/"))
	if !strings.HasSuffix(strings.ToLower(name), ".zip") {
		name = postLabProjectFile
	}
	return savePostLabExport(a.ctx, runtime.SaveDialogOptions{
		Title: "画像付き下書きを保存", DefaultFilename: name, DefaultDirectory: a.postLabSharedDirectory(), CanCreateDirectories: true,
		Filters: []runtime.FileFilter{{DisplayName: "画像付き下書き", Pattern: "*.zip"}},
	}, archive)
}

func (a *App) OpenInstagramDraftFile() (*InstagramDraftFile, error) {
	if a.ctx == nil {
		return nil, fmt.Errorf("アプリの準備ができていません．")
	}
	selected, err := postLabOpenDialog(a.ctx, runtime.OpenDialogOptions{
		Title: "Instagramの下書きを開く", DefaultDirectory: a.postLabSharedDirectory(),
		Filters: []runtime.FileFilter{{DisplayName: "Instagramの下書き", Pattern: "*.json;*.zip"}},
	})
	if err != nil || selected == "" {
		return nil, err
	}
	f, err := os.Open(selected)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("下書きファイルを選んでください．")
	}
	name := filepath.Base(selected)
	if strings.EqualFold(filepath.Ext(name), ".json") {
		raw, err := io.ReadAll(io.LimitReader(f, instagram.MaxDraftBytes+1))
		if err != nil {
			return nil, err
		}
		if len(raw) > instagram.MaxDraftBytes {
			return nil, fmt.Errorf("下書きJSONは1 MiB以内にしてください．")
		}
		return &InstagramDraftFile{Name: name, DraftJSON: string(raw)}, nil
	}
	return unpackInstagramProject(f, info.Size(), name)
}

func (a *App) postLabSharedDirectory() string {
	if a.dataDir != "" {
		dir := filepath.Join(a.dataDir, "content", "shared")
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return dir
		}
	}
	return ""
}

func packInstagramProject(draftJSON string, sources []string) ([]byte, error) {
	draft, err := instagram.ParseDraft([]byte(draftJSON))
	if err != nil {
		return nil, err
	}
	if len(sources) == 0 || len(sources) != len(draft.Images) {
		return nil, fmt.Errorf("下書きに使う元画像をすべて追加してください．")
	}
	var out bytes.Buffer
	archive := zip.NewWriter(&out)
	remaining := maxPostLabSources
	for i, source := range sources {
		if len(source) > base64.StdEncoding.EncodedLen(min(remaining, instagram.MaxImageBytes)) {
			return nil, fmt.Errorf("画像は1枚30 MiB，合計48 MiBまで保存できます．")
		}
		raw, err := base64.StdEncoding.DecodeString(source)
		if err != nil {
			return nil, fmt.Errorf("画像%dを読み込めません．", i+1)
		}
		if len(raw) > remaining || len(raw) > instagram.MaxImageBytes {
			return nil, fmt.Errorf("画像は1枚30 MiB，合計48 MiBまで保存できます．")
		}
		remaining -= len(raw)
		_, ext, err := postLabPhotoType(raw)
		if err != nil {
			return nil, fmt.Errorf("画像%d：%w", i+1, err)
		}
		entry := postLabPhotoPath(i, draft.Images[i].Filename, ext)
		part, err := archive.CreateHeader(&zip.FileHeader{Name: entry, Method: zip.Store})
		if err != nil {
			return nil, err
		}
		if _, err := part.Write(raw); err != nil {
			return nil, err
		}
		draft.Images[i].Filename = entry
	}
	var draftBuffer bytes.Buffer
	encoder := json.NewEncoder(&draftBuffer)
	encoder.SetEscapeHTML(false)
	if err := encoder.Encode(draft); err != nil {
		return nil, err
	}
	if draftBuffer.Len() > instagram.MaxDraftBytes {
		return nil, fmt.Errorf("下書きJSONは1 MiB以内にしてください．")
	}
	manifest, err := archive.Create(postLabDraftEntry)
	if err != nil {
		return nil, err
	}
	if _, err := manifest.Write(draftBuffer.Bytes()); err != nil {
		return nil, err
	}
	if err := archive.Close(); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

func unpackInstagramProject(reader io.ReaderAt, size int64, name string) (*InstagramDraftFile, error) {
	if size > maxPostLabArchive {
		return nil, fmt.Errorf("画像付き下書きが大きすぎます．")
	}
	archive, err := zip.NewReader(reader, size)
	if err != nil {
		return nil, fmt.Errorf("画像付き下書きのZIPを開けません．")
	}
	if len(archive.File) < 2 || len(archive.File) > 21 {
		return nil, fmt.Errorf("下書きと元画像1〜20枚を含むZIPを選んでください．")
	}
	entries := make(map[string]*zip.File, len(archive.File))
	for _, file := range archive.File {
		if entries[file.Name] != nil || !file.Mode().IsRegular() {
			return nil, fmt.Errorf("ZIPに重複した項目か通常のファイル以外の項目があります．")
		}
		entries[file.Name] = file
	}
	manifest, err := readPostLabEntry(entries[postLabDraftEntry], instagram.MaxDraftBytes)
	if err != nil {
		return nil, fmt.Errorf("ZIPの下書きJSONを読み込めません．%w", err)
	}
	draft, err := instagram.ParseDraft(manifest)
	if err != nil {
		return nil, err
	}
	if len(draft.Images)+1 != len(entries) {
		return nil, fmt.Errorf("下書きに対応する元画像の枚数が一致しません．")
	}
	result := &InstagramDraftFile{Name: name, DraftJSON: string(manifest)}
	remaining := maxPostLabSources
	for i, media := range draft.Images {
		entryPrefix := fmt.Sprintf("images/%02d-", i+1)
		photoName, ok := strings.CutPrefix(media.Filename, entryPrefix)
		if !ok || photoName == "" || strings.ContainsAny(photoName, "/\\") {
			return nil, fmt.Errorf("画像%dの保存先が正しくありません．", i+1)
		}
		raw, err := readPostLabEntry(entries[media.Filename], min(remaining, instagram.MaxImageBytes))
		if err != nil {
			return nil, fmt.Errorf("画像%d：%w", i+1, err)
		}
		remaining -= len(raw)
		mime, ext, err := postLabPhotoType(raw)
		if err != nil {
			return nil, fmt.Errorf("画像%d：%w", i+1, err)
		}
		if postLabPhotoPath(i, photoName, ext) != media.Filename {
			return nil, fmt.Errorf("画像%dのファイル名と形式が一致しません．", i+1)
		}
		result.Photos = append(result.Photos, InstagramDraftPhoto{Name: photoName, MIME: mime, Data: base64.StdEncoding.EncodeToString(raw)})
	}
	return result, nil
}

func readPostLabEntry(file *zip.File, limit int) ([]byte, error) {
	if file == nil {
		return nil, fmt.Errorf("必要なファイルがZIPにありません．")
	}
	if file.UncompressedSize64 > uint64(limit) {
		return nil, fmt.Errorf("ZIP内のファイルが大きすぎます．")
	}
	entry, err := file.Open()
	if err != nil {
		return nil, err
	}
	defer entry.Close()
	raw, err := io.ReadAll(io.LimitReader(entry, int64(limit)+1))
	if len(raw) > limit {
		return nil, fmt.Errorf("ZIP内のファイルが大きすぎます．")
	}
	return raw, err
}

func postLabPhotoType(data []byte) (mime, extension string, err error) {
	config, format, err := image.DecodeConfig(bytes.NewReader(data))
	if err != nil || config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > instagram.MaxImagePixels {
		return "", "", fmt.Errorf("画像を読み込めません．JPEG・PNG・WebPの8000万画素以内の画像を選んでください．")
	}
	switch format {
	case "jpeg":
		return "image/jpeg", ".jpg", nil
	case "png", "webp":
		return "image/" + format, "." + format, nil
	default:
		return "", "", fmt.Errorf("JPEG・PNG・WebPの画像を選んでください．")
	}
}

func postLabPhotoPath(index int, name, ext string) string {
	base := path.Base(strings.ReplaceAll(name, "\\", "/"))
	base = strings.TrimSuffix(base, path.Ext(base))
	base = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '-'
		}
		return r
	}, base)
	letters := []rune(base)
	if len(letters) > 50 {
		letters = letters[:50]
	}
	base = strings.Trim(string(letters), " .")
	if base == "" {
		base = "photo"
	}
	return fmt.Sprintf("images/%02d-%s%s", index+1, base, ext)
}

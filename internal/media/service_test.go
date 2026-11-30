package media

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"karte/internal/webpchunk"
)

func TestGalleryLists(t *testing.T) {
	service := Service{DataDir: t.TempDir()}
	files := []string{
		"data/image/shared.WEBP",
		"data/image/original.png",
		"content/clips/assets/sample/figure.png",
		"content/clips/assets/sample/figure.webp",
		"content/clips/assets/sample/diagram.JPG",
		"content/clips/assets/sample/ignored.svg",
		"content/clips/assets/sample/private.gif",
		"data/image/private.webp",
		"data/csv/older.csv",
		"data/csv/nested/newer.CSV",
		"data/csv/ignored.tsv",
		"data/csv/private.csv",
	}
	for i, name := range files {
		path := filepath.Join(service.DataDir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte("sample"), 0o644); err != nil {
			t.Fatal(err)
		}
		modTime := time.Unix(int64(i), 0)
		if err := os.Chtimes(path, modTime, modTime); err != nil {
			t.Fatal(err)
		}
	}
	service.IsDecisionStoragePath = func(path string) bool {
		return strings.HasPrefix(filepath.Base(path), "private.")
	}

	images := service.GetImageList()
	var imagePaths []string
	for _, item := range images {
		imagePaths = append(imagePaths, item.Path)
	}
	wantImages := []string{
		"content/clips/assets/sample/diagram.JPG",
		"content/clips/assets/sample/figure.webp",
		"data/image/original.png",
		"data/image/shared.WEBP",
	}
	if !slices.Equal(imagePaths, wantImages) {
		t.Fatalf("image paths = %v, want %v", imagePaths, wantImages)
	}
	if images[1].OriginalPath != "content/clips/assets/sample/figure.png" || images[1].MetadataPath != "content/clips/assets/sample/figure.yaml" {
		t.Fatalf("unexpected Web Clip image entry: %+v", images[1])
	}

	var csvPaths []string
	for _, item := range service.GetCsvList() {
		csvPaths = append(csvPaths, item.Path)
	}
	wantCSVs := []string{"data/csv/nested/newer.CSV", "data/csv/older.csv"}
	if !slices.Equal(csvPaths, wantCSVs) {
		t.Fatalf("CSV paths = %v, want %v", csvPaths, wantCSVs)
	}
}

func TestImageMetadataRejectsPathsOutsideDataDir(t *testing.T) {
	parent := t.TempDir()
	service := Service{DataDir: filepath.Join(parent, "data")}
	for _, path := range []string{
		"../outside.webp",
		filepath.Join(parent, "outside.webp"),
	} {
		if _, err := service.GetImageMetadata(path); err == nil || !strings.Contains(err.Error(), "outside data directory") {
			t.Errorf("GetImageMetadata(%q) error = %v, want outside-directory error", path, err)
		}
		if ok, err := service.SaveImageMetadata(path, "title: Sample\n"); ok || err == nil || !strings.Contains(err.Error(), "outside data directory") {
			t.Errorf("SaveImageMetadata(%q) = %v, %v, want outside-directory error", path, ok, err)
		}
	}
	if _, err := os.Stat(filepath.Join(parent, "outside.yaml")); !os.IsNotExist(err) {
		t.Fatalf("outside metadata stat = %v, want file to be absent", err)
	}
}

func TestSaveImageMetadata(t *testing.T) {
	service := Service{DataDir: t.TempDir()}
	path := filepath.Join(service.DataDir, "sample.webp")
	// Only the container header is needed to exercise the metadata chunks.
	const header = "RIFF\x04\x00\x00\x00WEBP"
	if err := os.WriteFile(path, []byte(header), 0o644); err != nil {
		t.Fatal(err)
	}

	const content = "title: Sample\ntags: [example]\n"
	if ok, err := service.SaveImageMetadata(path, content); err != nil || !ok {
		t.Fatalf("SaveImageMetadata = %v, %v", ok, err)
	}
	data, err := os.ReadFile(filepath.Join(service.DataDir, "sample.yaml"))
	if err != nil || string(data) != content {
		t.Fatalf("metadata file = %q, %v", data, err)
	}
	tags, err := webpchunk.ReadTagsFromWebP(path)
	if err != nil || !slices.Equal(tags, []string{"example"}) {
		t.Fatalf("WebP tags = %v, %v", tags, err)
	}

	if ok, err := service.SaveImageSystemMetadata("sample.webp", "title: System sample\n"); err != nil || !ok {
		t.Fatalf("SaveImageSystemMetadata = %v, %v", ok, err)
	}
	metadata, err := service.GetImageSystemMetadata("sample.webp")
	if err != nil || !strings.Contains(metadata, "title: System sample") || !strings.Contains(metadata, "schema: karte.image.metadata.v1") {
		t.Fatalf("GetImageSystemMetadata = %q, %v", metadata, err)
	}
}

//go:build cgo

package media

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/color"
	"os"
	"path"
	"path/filepath"
	"testing"

	"karte/internal/webpchunk"
	"karte/internal/webputil"
)

func TestIndependentWebP(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	photo := testWebP(t, color.RGBA{R: 240, A: 255})
	separate := testWebP(t, color.RGBA{B: 240, A: 255})
	const name = "data/image/photo.webp"
	const source = "data/image/photo_source.webp"
	putMedia(t, s, name, photo)
	putMedia(t, s, source, separate)
	if items := s.GetImageList(); len(items) != 2 || items[0].OriginalPath != "" || items[1].OriginalPath != "" {
		t.Fatalf("independent images: %+v", items)
	}
	renamed, err := s.RenameImageFile(name, "renamed.webp")
	if err != nil {
		t.Fatal(err)
	}
	checkMedia(t, s, source, separate)
	putMedia(t, s, sourceName(renamed), separate)
	if err := s.DeleteImageFile(renamed); err != nil {
		t.Fatal(err)
	}
	checkMedia(t, s, sourceName(renamed), separate)
	checkMissing(t, s, ".trash/0/renamed_source.webp")
}

func TestWebPImportOriginal(t *testing.T) {
	for _, legacy := range []bool{false, true} {
		name := "current"
		if legacy {
			name = "legacy"
		}
		t.Run(name, func(t *testing.T) {
			s := Service{DataDir: t.TempDir()}
			data := testWebP(t, color.RGBA{G: 240, A: 255})
			imported, err := s.ImportImageBase64("photo.webp", base64.StdEncoding.EncodeToString([]byte(data)))
			if err != nil {
				t.Fatal(err)
			}
			if legacy {
				if err := os.Remove(filepath.Join(s.DataDir, sourceMarker(imported))); err != nil {
					t.Fatal(err)
				}
				if err := webpchunk.WriteTagsToWebP(filepath.Join(s.DataDir, imported), []string{"photo"}); err != nil {
					t.Fatal(err)
				}
			}
			checkMedia(t, s, sourceName(imported), data)
			if items := s.GetImageList(); len(items) != 1 || items[0].OriginalPath != sourceName(imported) {
				t.Fatalf("imported gallery: %+v", items)
			}
			renamed, err := s.RenameImageFile(imported, "renamed.WeBp")
			if err != nil {
				t.Fatal(err)
			}
			checkMissing(t, s, sourceName(imported))
			if items := s.GetImageList(); len(items) != 1 || items[0].OriginalPath != sourceName(renamed) {
				t.Fatalf("renamed gallery: %+v", items)
			}
			if err := s.DeleteImageFile(renamed); err != nil {
				t.Fatal(err)
			}
			checkMedia(t, s, path.Join(".trash/0", path.Base(sourceName(renamed))), data)
			if !legacy {
				checkMedia(t, s, path.Join(".trash/0", path.Base(sourceMarker(renamed))), sourceHash([]byte(data)))
			}
		})
	}
}

func testWebP(t *testing.T, color color.RGBA) string {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 2, 2))
	for y := range 2 {
		for x := range 2 {
			img.SetRGBA(x, y, color)
		}
	}
	var encoded bytes.Buffer
	if err := webputil.EncodeWebP(&encoded, img, true); err != nil {
		t.Fatal(err)
	}
	return encoded.String()
}

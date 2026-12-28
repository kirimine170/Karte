package main

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/kirimine170/KarteRenderer/instagram"
	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func TestInstagramProjectReopensWithOriginalImagesAndEdits(t *testing.T) {
	saveDialog, openDialog := postLabSaveDialog, postLabOpenDialog
	t.Cleanup(func() { postLabSaveDialog, postLabOpenDialog = saveDialog, openDialog })
	root := t.TempDir()
	shared := filepath.Join(root, "content", "shared")
	destination := filepath.Join(shared, "team", "撮影下書き.postlab.zip")
	if err := os.MkdirAll(filepath.Dir(destination), 0700); err != nil {
		t.Fatal(err)
	}
	postLabSaveDialog = func(_ context.Context, opts runtime.SaveDialogOptions) (string, error) {
		if opts.DefaultFilename != postLabProjectFile || opts.DefaultDirectory != shared {
			t.Fatalf("unexpected save options: %+v", opts)
		}
		return destination, nil
	}
	postLabOpenDialog = func(_ context.Context, opts runtime.OpenDialogOptions) (string, error) {
		if opts.DefaultDirectory != shared {
			t.Fatalf("unexpected open options: %+v", opts)
		}
		return destination, nil
	}
	var sources []string
	for _, width := range []int{4, 8} {
		var buf bytes.Buffer
		if err := png.Encode(&buf, image.NewRGBA(image.Rect(0, 0, width, 5))); err != nil {
			t.Fatal(err)
		}
		sources = append(sources, base64.StdEncoding.EncodeToString(buf.Bytes()))
	}
	draft := instagram.Draft{
		Schema: "karte.instagram-draft", Version: 1, Mode: "app", Caption: "夕暮れの散歩．\n#風景", Aspect: "1",
		Images: []instagram.Media{
			{Filename: "散歩.png", Crop: &instagram.Crop{X: .21, Y: .7, Zoom: 1.5}},
			{Filename: "散歩.png", Crop: &instagram.Crop{X: .6, Y: .25, Zoom: 2}},
		},
		Simulation: instagram.Simulation{Devices: []string{"android"}, TextScale: 125},
	}
	raw, err := json.Marshal(draft)
	if err != nil {
		t.Fatal(err)
	}
	app := &App{ctx: context.Background(), dataDir: root}
	if saved, err := app.SaveInstagramProject("", string(raw), sources); err != nil || saved != destination {
		t.Fatalf("save = %q, %v", saved, err)
	}
	opened, err := (&App{ctx: context.Background(), dataDir: root}).OpenInstagramDraftFile()
	if err != nil {
		t.Fatal(err)
	}
	if opened.Name != filepath.Base(destination) || len(opened.Photos) != len(sources) {
		t.Fatalf("unexpected reopened project: %+v", opened)
	}
	restored, err := instagram.ParseDraft([]byte(opened.DraftJSON))
	if err != nil {
		t.Fatal(err)
	}
	if restored.Caption != draft.Caption || restored.Aspect != draft.Aspect || restored.Simulation.TextScale != 125 || restored.Simulation.Devices[0] != "android" {
		t.Fatalf("settings changed: %+v", restored)
	}
	for i, photo := range opened.Photos {
		if photo.Name != "散歩.png" || photo.MIME != "image/png" || photo.Data != sources[i] || *restored.Images[i].Crop != *draft.Images[i].Crop {
			t.Fatalf("photo %d or its crop changed", i+1)
		}
	}
	if restored.Images[0].Filename == restored.Images[1].Filename {
		t.Fatal("same-name originals must have distinct archive entries")
	}
	postLabOpenDialog = func(context.Context, runtime.OpenDialogOptions) (string, error) { return "", nil }
	if result, err := app.OpenInstagramDraftFile(); result != nil || err != nil {
		t.Fatalf("cancel = %+v, %v", result, err)
	}
}

func TestInstagramProjectRejectsUnexpectedArchiveEntries(t *testing.T) {
	var buf bytes.Buffer
	archive := zip.NewWriter(&buf)
	manifest, err := archive.Create(postLabDraftEntry)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := manifest.Write([]byte(`{"schema":"karte.instagram-draft","version":1,"mode":"app","aspect":"0.8","images":[{"filename":"outside.png"}]}`)); err != nil {
		t.Fatal(err)
	}
	if _, err := archive.Create("outside.png"); err != nil {
		t.Fatal(err)
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := unpackInstagramProject(bytes.NewReader(buf.Bytes()), int64(buf.Len()), "invalid.zip"); err == nil {
		t.Fatal("accepted an image path outside the package layout")
	}
}

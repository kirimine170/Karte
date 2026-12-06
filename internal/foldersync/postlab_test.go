package foldersync

import (
	"archive/zip"
	"bytes"
	"context"
	"testing"
)

func TestPostLabArchiveSyncsBetweenWorkspaces(t *testing.T) {
	sender, remote, drive, target := fixture(t)
	const name = "karte-instagram.postlab.zip"
	const local = "content/shared/team/" + name
	var data bytes.Buffer
	archive := zip.NewWriter(&data)
	for _, item := range []struct{ name, content string }{{"draft.json", "draft"}, {"images/01-photo.png", "\x89PNG\r\n\x1a\n"}} {
		entry, err := archive.Create(item.name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := entry.Write([]byte(item.content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	writeLocal(t, sender, local, data.String())
	writeLocal(t, sender, "content/shared/team/.karte-write-postlab-in-progress", "partial")
	ctx := context.Background()
	if err := Sync(ctx, sender, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	if remote.writes != 1 {
		t.Fatalf("expected exactly one shared upload, got %d", remote.writes)
	}
	receiver := t.TempDir()
	if err := Add(ctx, receiver, target.Name, target.FolderID, "account", drive); err != nil {
		t.Fatal(err)
	}
	if err := Sync(ctx, receiver, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	expectLocal(t, receiver, local, data.String())
}

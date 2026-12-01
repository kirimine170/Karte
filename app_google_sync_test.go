package main

import (
	"os"
	"testing"
)

func TestGoogleLoginGuideMarker(t *testing.T) {
	dir := t.TempDir()
	app := &App{dataDir: dir}
	if _, err := os.Stat(app.googleGuidePath()); !os.IsNotExist(err) {
		t.Fatalf("fresh data directory: %v", err)
	}
	if err := app.DismissGoogleLoginGuide(); err != nil {
		t.Fatal(err)
	}
	reopened := &App{dataDir: dir}
	raw, err := os.ReadFile(reopened.googleGuidePath())
	if err != nil || len(raw) != 0 {
		t.Fatalf("expected empty dismissal marker, got %d bytes: %v", len(raw), err)
	}
}

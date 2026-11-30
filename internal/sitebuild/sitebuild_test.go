package sitebuild

import (
	"bytes"
	"os"
	"path/filepath"
	"testing"

	"karte/internal/decisionlog"
)

func TestInitProject(t *testing.T) {
	root := t.TempDir()
	if err := InitProject(root); err != nil {
		t.Fatal(err)
	}
	for _, path := range []string{".mdsys", "content", "data", "themes/default"} {
		info, err := os.Stat(filepath.Join(root, path))
		if err != nil {
			t.Fatal(err)
		}
		if !info.IsDir() {
			t.Errorf("%s is not a directory", path)
		}
	}
}

func TestBuild(t *testing.T) {
	root := t.TempDir()
	if err := InitProject(root); err != nil {
		t.Fatal(err)
	}
	files := map[string]string{
		"content/ordinary.md":       "# Synthetic heading\n\nSynthetic text.\n",
		decisionlog.Path("example"): "# Synthetic decision\n",
		decisionlog.RequestMetaPath: "# Synthetic metadata\n",
		"public/obsolete.html":      "obsolete output",
	}
	for path, body := range files {
		path = filepath.Join(root, path)
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(path, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.Symlink(filepath.Join(root, decisionlog.RequestMetaPath), filepath.Join(root, "content/alias.md")); err != nil {
		t.Fatal(err)
	}
	if err := Build(root); err != nil {
		t.Fatal(err)
	}
	html, err := os.ReadFile(filepath.Join(root, "public/ordinary.html"))
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Contains(html, []byte("<p>Synthetic text.</p>")) {
		t.Error("ordinary Markdown was not rendered as HTML")
	}
	entries, err := os.ReadDir(filepath.Join(root, "public"))
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != "ordinary.html" {
		t.Errorf("public should contain only ordinary.html, got %v", entries)
	}
	index, err := os.ReadFile(filepath.Join(root, ".mdsys/index.json"))
	if err != nil {
		t.Fatal(err)
	}
	want := `{
  "items": [
    {
      "id": "ordinary.md",
      "path": "ordinary.md"
    }
  ]
}`
	if string(index) != want {
		t.Errorf("unexpected site index: %s", index)
	}
}

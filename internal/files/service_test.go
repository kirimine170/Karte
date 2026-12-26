package files

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"karte/internal/decisionlog"
)

func TestGetFileList(t *testing.T) {
	s := testService(t)
	const markdown = "---\ntitle: Synthetic note\n---\nBody text\n"
	writeFixture(t, s.DataDir, "content/nested/note.MD", markdown)
	writeFixture(t, s.DataDir, "content/chart.PDF", "%PDF-1.4\n")
	writeFixture(t, s.DataDir, "content/ignored.txt", "ignored")
	writeFixture(t, s.DataDir, decisionlog.Path("fixture"), "# Decision\n")

	items := s.GetFileList()
	if len(items) != 2 {
		t.Fatalf("GetFileList() returned %d items, want 2: %+v", len(items), items)
	}
	want := []FileItem{
		{Path: "content/chart.PDF", Title: "chart", SearchText: "chart.PDF"},
		{Path: "content/nested/note.MD", Title: "Synthetic note", SearchText: markdown},
	}
	for i, item := range items {
		if item.ModTime.IsZero() {
			t.Errorf("missing modification time for %s", item.Path)
		}
		want[i].ModTime = item.ModTime
		if item != want[i] {
			t.Errorf("GetFileList()[%d] = %+v, want %+v", i, item, want[i])
		}
	}
}

func TestGetFileListEmpty(t *testing.T) {
	s := testService(t)
	if got := s.GetFileList(); len(got) != 0 {
		t.Errorf("GetFileList() = %+v, want an empty list", got)
	}
}

func TestCreateNewFile(t *testing.T) {
	s := testService(t)
	if ok, err := s.CreateNewFile("sample"); !ok || err != nil {
		t.Fatalf("CreateNewFile() = %v, %v", ok, err)
	}
	data, err := os.ReadFile(filepath.Join(s.DataDir, "content", "sample.md"))
	if err != nil {
		t.Fatal(err)
	}
	const want = "# sample\n\nStart writing your content here...\n"
	if string(data) != want {
		t.Errorf("created file = %q, want %q", data, want)
	}
	if ok, err := s.CreateNewFile("sample.md"); ok || err == nil {
		t.Errorf("CreateNewFile() on existing file = %v, %v", ok, err)
	}
}

func TestResolveContentPath(t *testing.T) {
	s := testService(t)
	root, err := filepath.EvalSymlinks(s.DataDir)
	if err != nil {
		t.Fatal(err)
	}
	writeFixture(t, root, "outside/note.md", "# Outside\n")
	writeFixture(t, root, decisionlog.Path("fixture"), "# Decision\n")
	if err := os.Symlink(filepath.Join(root, "outside"), filepath.Join(root, "content", "escape")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(root, decisionlog.Path("fixture")), filepath.Join(root, "content", "decision.md")); err != nil {
		t.Fatal(err)
	}

	validPath := "content/new/note.md"
	if got, ok := s.ResolveContentPath(validPath); !ok || got != filepath.Join(root, filepath.FromSlash(validPath)) {
		t.Errorf("ResolveContentPath(%q) = %q, %v", validPath, got, ok)
	}
	for _, path := range []string{
		filepath.Join(root, "content", "note.md"),
		"outside/note.md",
		"content/../outside/note.md",
		"content/escape/note.md",
		"content/escape/new.md",
		decisionlog.Path("fixture"),
		"content/decision.md",
	} {
		if got, ok := s.ResolveContentPath(path); ok {
			t.Errorf("ResolveContentPath(%q) accepted %q", path, got)
		}
	}
}

func testService(t *testing.T) Service {
	t.Helper()
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, "content"), 0755); err != nil {
		t.Fatal(err)
	}
	return Service{DataDir: root, EphyConfigRoot: t.TempDir()}
}

func writeFixture(t *testing.T, root, path, content string) {
	t.Helper()
	absolute := filepath.Join(root, filepath.FromSlash(path))
	if err := os.MkdirAll(filepath.Dir(absolute), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(absolute, []byte(content), 0644); err != nil {
		t.Fatal(err)
	}
}

func TestLoadFileDoesNotRewriteSharedMirror(t *testing.T) {
	s := testService(t)
	writeFixture(t, s.DataDir, "content/shared/team/note.md", "plain\n")
	writeFixture(t, s.DataDir, "content/personal.md", "plain\n")
	if loaded, err := s.LoadFile("content/shared/team/note.md"); err != nil || loaded != "plain\n" {
		t.Fatalf("shared load = %q, %v", loaded, err)
	}
	raw, _ := os.ReadFile(filepath.Join(s.DataDir, "content/shared/team/note.md"))
	if string(raw) != "plain\n" {
		t.Fatalf("opening a shared file rewrote it: %q", raw)
	}
	if loaded, err := s.LoadFile("content/personal.md"); err != nil || !strings.Contains(loaded, "doc_id:") {
		t.Fatalf("personal load = %q, %v", loaded, err)
	}
}

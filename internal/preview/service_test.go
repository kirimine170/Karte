package preview

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestRenderDocumentImages(t *testing.T) {
	const docPath = "content/clips/example.md"
	for _, tc := range []struct {
		name    string
		exists  bool
		blocked bool
		want    string
	}{
		{"relative image", true, false, "/image/content/clips/assets/diagram.png"},
		{"missing image", false, false, "assets/diagram.png"},
		{"decision storage image", true, true, "assets/diagram.png"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			imagePath := filepath.Join(root, "content", "clips", "assets", "diagram.png")
			if tc.exists {
				if err := os.MkdirAll(filepath.Dir(imagePath), 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(imagePath, []byte("synthetic image"), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			s := Service{
				DataDir: root,
				IsDecisionStoragePath: func(path string) bool {
					return tc.blocked && path == imagePath
				},
			}

			html, err := s.Render(docPath, "![diagram](assets/diagram.png)")
			if err != nil {
				t.Fatal(err)
			}
			if !strings.Contains(html, `src="`+tc.want+`"`) {
				t.Fatalf("expected image source %q, got %s", tc.want, html)
			}
		})
	}
}

func TestCustomCSS(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	assertContents := func(want string) {
		t.Helper()
		got, err := s.GetCustomCSS()
		if err != nil || got != want {
			t.Fatalf("GetCustomCSS() = %q, %v, want %q", got, err, want)
		}
	}

	assertContents("")
	const css = "p { color: red; }\n"
	if err := s.SetCustomCSS(css); err != nil {
		t.Fatal(err)
	}
	assertContents(css)
	path := filepath.Join(s.DataDir, "themes", "custom.css")
	if got, err := os.ReadFile(path); err != nil || string(got) != css {
		t.Fatalf("reading %s returned %q, %v", path, got, err)
	}

	if err := s.ClearCustomCSS(); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("expected CSS file to be removed, got %v", err)
	}
	assertContents("")
	if err := s.ClearCustomCSS(); err != nil {
		t.Fatal(err)
	}
}

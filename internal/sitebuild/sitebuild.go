package sitebuild

import (
	"encoding/json"
	"io/fs"
	"os"
	"path/filepath"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
	"karte/internal/inbox"

	karterenderer "github.com/kirimine170/KarteRenderer"
)

// Build renders project content into the public directory.
func Build(root string) error {
	// ensure root is absolute
	absRoot, err := filepath.Abs(root)
	if err != nil {
		return err
	}
	root, err = filepath.EvalSymlinks(absRoot)
	if err != nil {
		return err
	}

	var managed map[string]bool
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		var err error
		managed, err = canonical.ManagedPaths(w)
		return err
	}); err != nil {
		return err
	}
	pub := filepath.Join(root, "public")
	tmp := filepath.Join(root, ".mdsys", "_public_tmp")
	_ = os.RemoveAll(tmp)
	if err := os.MkdirAll(tmp, 0o755); err != nil {
		return err
	}

	type IndexEntry struct {
		ID   string `json:"id"`
		Path string `json:"path"`
	}
	type Index struct {
		Items []IndexEntry `json:"items"`
	}
	idx := Index{}

	contentDir := filepath.Join(root, "content")
	walkErr := fs.WalkDir(os.DirFS(contentDir), ".", func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		relative := filepath.Join("content", p)
		if decisionlog.IsPath(relative) || inbox.IsPath(relative) {
			if d.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if d.IsDir() {
			return nil
		}
		if filepath.Ext(p) != ".md" {
			return nil
		}
		src := filepath.Join(contentDir, p)
		if d.Type()&os.ModeSymlink != 0 && isPrivateStoragePath(root, src) {
			return nil
		}
		raw, readErr := os.ReadFile(src)
		if readErr != nil {
			return readErr
		}
		if canonical.IsRecordPath(filepath.Join("content", p), raw, managed) {
			return nil
		}
		dst := filepath.Join(tmp, p[:len(p)-3]+".html")
		if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
			return err
		}
		html, _, err := karterenderer.RenderMarkdown(root, src)
		if err != nil {
			return err
		}
		if err := os.WriteFile(dst, []byte(html), 0o644); err != nil {
			return err
		}
		id := filepath.ToSlash(p)
		idx.Items = append(idx.Items, IndexEntry{ID: id, Path: id})
		return nil
	})
	if walkErr != nil {
		return walkErr
	}
	b, _ := json.MarshalIndent(idx, "", "  ")
	_ = os.WriteFile(filepath.Join(root, ".mdsys", "index.json"), b, 0o644)
	// ここで原子的入れ替え（旧publicを消してからrename）
	_ = os.RemoveAll(pub)
	if err := os.Rename(tmp, pub); err != nil {
		// 失敗時は tmp を消しておく（次回ビルドに影響しないように）
		_ = os.RemoveAll(tmp)
		return err
	}
	return nil
}

// InitProject creates the directories for a Karte project.
func InitProject(root string) error {
	paths := []string{".mdsys", "content", "data", filepath.Join("themes", "default")}
	for _, p := range paths {
		if err := os.MkdirAll(filepath.Join(root, p), 0o755); err != nil {
			return err
		}
	}
	return nil
}

func isPrivateStoragePath(root, path string) bool {
	realRoot, err := filepath.EvalSymlinks(root)
	if err != nil {
		return false
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return false
	}
	rel, err := filepath.Rel(realRoot, resolved)
	if err != nil {
		return false
	}
	return decisionlog.IsStoragePath(rel) || inbox.IsStoragePath(rel)
}

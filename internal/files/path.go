package files

import (
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"karte/internal/decisionlog"
)

func (s Service) canonicalContentRelative(absPath string) (string, error) {
	root, err := filepath.EvalSymlinks(s.DataDir)
	if err != nil {
		return "", err
	}
	relative, err := filepath.Rel(root, absPath)
	if err != nil || !filepath.IsLocal(relative) {
		return "", fmt.Errorf("invalid content path")
	}
	return relative, nil
}

// ResolveContentPath safely resolves a content path
func (s Service) ResolveContentPath(rel string) (string, bool) {
	rel = filepath.ToSlash(rel)
	if strings.HasPrefix(rel, "/") || rel != filepath.ToSlash(filepath.Clean(filepath.FromSlash(rel))) {
		return "", false
	}
	if !strings.HasPrefix(rel, "content/") || decisionlog.IsPath(rel) {
		return "", false
	}
	abs := filepath.Join(s.DataDir, filepath.FromSlash(rel))
	canonical, err := resolvePathThroughExistingAncestors(abs)
	if err != nil {
		return "", false
	}
	contentRoot, err := filepath.EvalSymlinks(filepath.Join(s.DataDir, "content"))
	if err != nil {
		return "", false
	}
	relToContent, err := filepath.Rel(contentRoot, canonical)
	if err != nil {
		return "", false
	}
	if filepath.IsAbs(relToContent) {
		return "", false
	}
	slashRel := filepath.ToSlash(relToContent)
	if slashRel == ".." || strings.HasPrefix(slashRel, "../") || decisionlog.IsPath("content/"+slashRel) {
		return "", false
	}
	return canonical, true
}

func resolvePathThroughExistingAncestors(candidate string) (string, error) {
	abs, err := filepath.Abs(candidate)
	if err != nil {
		return "", err
	}
	existing := abs
	for {
		if _, statErr := os.Lstat(existing); statErr == nil {
			break
		} else if !os.IsNotExist(statErr) {
			return "", statErr
		}
		parent := filepath.Dir(existing)
		if parent == existing {
			return "", fmt.Errorf("no existing path ancestor")
		}
		existing = parent
	}
	resolved, err := filepath.EvalSymlinks(existing)
	if err != nil {
		return "", err
	}
	remainder, err := filepath.Rel(existing, abs)
	if err != nil {
		return "", err
	}
	return filepath.Join(resolved, remainder), nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return err
	}
	defer out.Close()

	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Sync()
}

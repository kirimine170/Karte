// Package templateoverlay applies packaged templates to a Karte data directory.
package templateoverlay

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

const (
	manifestPath = ".mdsys/template-manifest.json"
	pendingPath  = ".mdsys/template-pending.json"
)

type manifest struct {
	Version   string            `json:"version"`
	Files     map[string]string `json:"files"`
	Protected map[string]bool   `json:"protected,omitempty"`
}

// WriteManifest records the contents of a template after packaging is complete.
func WriteManifest(templateDir string) error {
	root, err := os.OpenRoot(templateDir)
	if err != nil {
		return err
	}
	defer root.Close()
	current, err := scan(root)
	if err != nil {
		return err
	}
	return writeManifest(root, current)
}

func scan(root *os.Root) (manifest, error) {
	current := manifest{Files: make(map[string]string)}
	err := fs.WalkDir(root.FS(), ".", func(path string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		if strings.EqualFold(path, manifestPath) || strings.EqualFold(path, pendingPath) {
			if entry.IsDir() {
				return fs.SkipDir
			}
			return nil
		}
		if entry.IsDir() {
			return nil
		}
		name, err := filepath.Localize(path)
		if err != nil || !entry.Type().IsRegular() {
			return fmt.Errorf("unsupported template file %q", path)
		}
		hash, err := hashFile(root, name)
		if err != nil {
			return err
		}
		current.Files[path] = hash
		return nil
	})
	if err != nil {
		return manifest{}, err
	}
	current.Version, err = fileVersion(current.Files)
	return current, err
}

func fileVersion(files map[string]string) (string, error) {
	// JSON sorts map keys and escapes the paths, giving a stable file list.
	list, err := json.Marshal(files)
	if err != nil {
		return "", err
	}
	return fmt.Sprintf("%x", sha256.Sum256(list)), nil
}

func readManifest(root *os.Root) (manifest, error) {
	return readJSONManifest(root, manifestPath)
}

func readJSONManifest(root *os.Root, path string) (manifest, error) {
	var result manifest
	info, err := fileInfo(root, filepath.FromSlash(path))
	if err != nil {
		return result, err
	}
	if !info.Mode().IsRegular() {
		return result, fmt.Errorf("%s is not a regular file", path)
	}
	data, err := fs.ReadFile(root.FS(), path)
	if err != nil {
		return result, err
	}
	if err := json.Unmarshal(data, &result); err != nil {
		return result, err
	}
	if !validHash(result.Version) || result.Files == nil {
		return result, fmt.Errorf("invalid template manifest")
	}
	for filePath, hash := range result.Files {
		if _, err := filepath.Localize(filePath); err != nil || !validHash(hash) {
			return result, fmt.Errorf("invalid template manifest entry %q", filePath)
		}
	}
	return result, nil
}

func validHash(hash string) bool {
	decoded, err := hex.DecodeString(hash)
	return err == nil && len(decoded) == sha256.Size && hash == strings.ToLower(hash)
}

func hashFile(root *os.Root, name string) (string, error) {
	file, err := root.Open(name)
	if err != nil {
		return "", err
	}
	defer file.Close()
	hash := sha256.New()
	if _, err := io.Copy(hash, file); err != nil {
		return "", err
	}
	return hex.EncodeToString(hash.Sum(nil)), nil
}

func writeManifest(root *os.Root, current manifest) error {
	return writeJSON(root, manifestPath, current)
}

func writeJSON(root *os.Root, path string, current manifest) error {
	name := filepath.FromSlash(path)
	if _, err := fileInfo(root, filepath.Dir(name)); err != nil && !os.IsNotExist(err) {
		return err
	}
	if err := root.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		return err
	}
	data, err := json.MarshalIndent(current, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := stage(root, name, 0o644, func(file *os.File) error {
		_, err := file.Write(append(data, '\n'))
		return err
	})
	if err != nil {
		return err
	}
	defer root.Remove(tmp)
	return root.Rename(tmp, name)
}

func readPending(root *os.Root) (manifest, error) {
	return readJSONManifest(root, pendingPath)
}

func writePending(root *os.Root, current manifest) error {
	return writeJSON(root, pendingPath, current)
}

func clearPending(root *os.Root) error {
	err := root.Remove(filepath.FromSlash(pendingPath))
	if err != nil && !os.IsNotExist(err) {
		return err
	}
	return nil
}

package templateoverlay

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
)

var (
	applyMu         sync.Mutex
	linkFile        = (*os.Root).Link
	persistManifest = writeManifest
)

// Apply installs missing files and updates managed files with a matching baseline.
func Apply(templateDir, dataDir string) error {
	applyMu.Lock()
	defer applyMu.Unlock()

	source, err := os.OpenRoot(templateDir)
	if err != nil {
		return err
	}
	defer source.Close()
	if err := os.MkdirAll(dataDir, 0o755); err != nil {
		return err
	}
	target, err := os.OpenRoot(dataDir)
	if err != nil {
		return err
	}
	defer target.Close()
	previous, err := readManifest(target)
	migrating := os.IsNotExist(err)
	if err != nil && !migrating {
		return fmt.Errorf("read installed template manifest: %w", err)
	}
	packaged, err := readManifest(source)
	if err == nil && packaged.Version == previous.Version {
		version, err := fileVersion(packaged.Files)
		if err == nil && version == packaged.Version {
			return nil
		}
	}
	current, err := scan(source)
	if err != nil {
		return fmt.Errorf("read packaged template: %w", err)
	}
	if previous.Version == current.Version {
		return nil
	}
	if migrating {
		previous.Files = make(map[string]string)
		// Keep an interrupted first install distinct from a completed version.
		previous.Version = fmt.Sprintf("%x", sha256.Sum256([]byte("partial:"+current.Version)))
	}
	if previous.Protected == nil {
		previous.Protected = make(map[string]bool)
	}
	if err := recoverPending(target, &previous); err != nil {
		return err
	}

	for _, path := range slices.Sorted(maps.Keys(current.Files)) {
		baseline, protected := previous.Files[path], previous.Protected[path]
		if err := applyFile(source, target, path, current.Files[path], current.Version, &previous); err != nil {
			return fmt.Errorf("apply template %q: %w", path, err)
		}
		if baseline != previous.Files[path] || protected != previous.Protected[path] {
			if err := persistManifest(target, previous); err != nil {
				return fmt.Errorf("record template %q: %w", path, err)
			}
			if err := forgetPending(target, current.Version, path); err != nil {
				return err
			}
		}
	}
	previous.Version = current.Version
	if err := persistManifest(target, previous); err != nil {
		return err
	}
	return clearPending(target)
}

func recoverPending(target *os.Root, installed *manifest) error {
	pending, err := readPending(target)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("read pending template updates: %w", err)
	}
	changed := false
	for path, hash := range pending.Files {
		name := filepath.FromSlash(path)
		if installed.Protected[path] || userFile(path) {
			continue
		}
		info, err := fileInfo(target, name)
		if os.IsNotExist(err) {
			continue
		}
		if err != nil {
			return err
		}
		if !info.Mode().IsRegular() {
			protect(installed, path)
			changed = true
			continue
		}
		actual, err := hashFile(target, name)
		if err != nil {
			return err
		}
		if actual == hash {
			installed.Files[path] = hash
			delete(installed.Protected, path)
			changed = true
			continue
		}
		_, hasBaseline := installed.Files[path]
		if hasBaseline && actual == installed.Files[path] {
			continue
		}
		protect(installed, path)
		changed = true
	}
	if changed {
		if err := persistManifest(target, *installed); err != nil {
			return fmt.Errorf("record recovered template updates: %w", err)
		}
	}
	return nil
}

func recordPending(target *os.Root, version, path, hash string) error {
	pending, err := readPending(target)
	if os.IsNotExist(err) {
		pending = manifest{Version: version, Files: map[string]string{}}
		err = nil
	}
	if err != nil {
		return err
	}
	if pending.Files == nil {
		pending.Files = map[string]string{}
	}
	pending.Version = version
	pending.Files[path] = hash
	return writePending(target, pending)
}

func forgetPending(target *os.Root, version, path string) error {
	pending, err := readPending(target)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	delete(pending.Files, path)
	if len(pending.Files) == 0 {
		return clearPending(target)
	}
	pending.Version = version
	return writePending(target, pending)
}

func applyFile(source, target *os.Root, path, hash, version string, installed *manifest) error {
	name := filepath.FromSlash(path)
	baseline := installed.Files[path]
	protected := installed.Protected[path] || userFile(path)
	info, err := fileInfo(target, name)
	switch {
	case os.IsNotExist(err):
		if err := target.MkdirAll(filepath.Dir(name), 0o755); err != nil {
			return err
		}
	case err != nil:
		return err
	case protected || !info.Mode().IsRegular():
		protect(installed, path)
		return nil
	default:
		actual, err := hashFile(target, name)
		if err != nil {
			return err
		}
		_, hasBaseline := installed.Files[path]
		if !hasBaseline && actual == hash {
			// First install: an unedited managed file matches this template.
			installed.Files[path] = hash
			return nil
		}
		if actual != baseline {
			protect(installed, path)
			return nil
		}
		if baseline == hash {
			return nil
		}
	}

	src, err := source.Open(name)
	if err != nil {
		return err
	}
	defer src.Close()
	mode, err := src.Stat()
	if err != nil {
		return err
	}
	tmp, err := stage(target, name, mode.Mode().Perm(), func(file *os.File) error {
		digest := sha256.New()
		if _, err := io.Copy(io.MultiWriter(file, digest), src); err != nil {
			return err
		}
		if hex.EncodeToString(digest.Sum(nil)) != hash {
			return fmt.Errorf("template changed during copy")
		}
		return nil
	})
	if err != nil {
		return err
	}
	defer target.Remove(tmp)

	if err := recordPending(target, version, path, hash); err != nil {
		return err
	}

	if info == nil {
		// Linking publishes the complete file only if the destination is still absent.
		if err := linkFile(target, tmp, name); err != nil {
			_, err := fileInfo(target, name)
			switch {
			case err == nil:
				protect(installed, path)
				return nil
			case !os.IsNotExist(err):
				return err
			}
			if err := target.Rename(tmp, name); err != nil {
				if os.IsExist(err) {
					protect(installed, path)
					return nil
				}
				return err
			}
		}
	} else {
		// Check again after staging, which can take time for large files.
		latest, err := fileInfo(target, name)
		if err != nil {
			return err
		}
		if !os.SameFile(info, latest) || !latest.Mode().IsRegular() {
			protect(installed, path)
			return nil
		}
		actual, err := hashFile(target, name)
		if err != nil {
			return err
		}
		if actual != baseline {
			protect(installed, path)
			return nil
		}
		if err := target.Rename(tmp, name); err != nil {
			return err
		}
	}
	if protected {
		protect(installed, path)
	} else {
		installed.Files[path] = hash
	}
	return nil
}

func userFile(path string) bool {
	path = strings.ToLower(path)
	return strings.HasPrefix(path, "content/") || strings.HasPrefix(path, "data/audio/") ||
		path == "data/asr/config.json"
}

func protect(installed *manifest, path string) {
	delete(installed.Files, path)
	installed.Protected[path] = true
}

// fileInfo checks each parent without following links into another part of the data directory.
func fileInfo(root *os.Root, name string) (os.FileInfo, error) {
	parent := filepath.Dir(name)
	if parent != "." {
		info, err := fileInfo(root, parent)
		if err != nil {
			return nil, err
		}
		if !info.IsDir() {
			return nil, fmt.Errorf("%q is not a real directory", parent)
		}
	}
	return root.Lstat(name)
}

func stage(root *os.Root, name string, mode os.FileMode, write func(*os.File) error) (string, error) {
	tmp := filepath.Join(filepath.Dir(name), ".template-"+rand.Text())
	file, err := root.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return "", err
	}
	err = write(file)
	closeErr := file.Close()
	if err == nil {
		err = closeErr
	}
	if err != nil {
		root.Remove(tmp)
		return "", err
	}
	return tmp, nil
}

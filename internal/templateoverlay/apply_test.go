package templateoverlay

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestApplyUpdatesOnlyManagedFiles(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	files := []struct {
		path string
		edit bool
		want string
	}{
		{"content/note.md", true, "user edit"},
		{"data/audio/clip.wav", true, "user edit"},
		{"data/asr/config.json", true, "user edit"},
		{"themes/edited.css", true, "user edit"},
		{"themes/official.css", false, "new template"},
		{"content/unchanged.md", false, "old template"},
		{"data/audio/unchanged.wav", false, "old template"},
		{"themes/removed.css", false, "old template"},
	}
	for _, file := range files {
		putFile(t, source, file.path, "old template")
	}
	apply(t, source, target)
	for _, file := range files {
		expectFile(t, target, file.path, "old template")
		if file.edit {
			putFile(t, target, file.path, "user edit")
		}
		if file.path != "themes/removed.css" {
			putFile(t, source, file.path, "new template")
		}
	}
	if err := os.Remove(filepath.Join(source, "themes/removed.css")); err != nil {
		t.Fatal(err)
	}
	putFile(t, source, "themes/added.css", "added template")
	apply(t, source, target)
	for _, file := range files {
		expectFile(t, target, file.path, file.want)
	}
	expectFile(t, target, "themes/added.css", "added template")
}

func TestApplyMigratesExistingData(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "themes/matching.css", "old template")
	putFile(t, source, "themes/different.css", "old template")
	putFile(t, source, "data/asr/config.json", "old template")
	putFile(t, source, "themes/missing.css", "old template")
	putFile(t, target, "themes/matching.css", "old template")
	putFile(t, target, "themes/different.css", "user edit")
	putFile(t, target, "data/asr/config.json", "old template")

	unchanged := watchFiles(t, target, "themes/matching.css", "themes/different.css", "data/asr/config.json")
	apply(t, source, target)
	unchanged()
	expectFile(t, target, "themes/matching.css", "old template")
	expectFile(t, target, "themes/different.css", "user edit")
	expectFile(t, target, "data/asr/config.json", "old template")
	expectFile(t, target, "themes/missing.css", "old template")

	// The next template matches the edit, but that coincidence cannot adopt the file.
	putFile(t, source, "themes/different.css", "user edit")
	putFile(t, source, "themes/matching.css", "new template")
	putFile(t, source, "themes/missing.css", "new template")
	putFile(t, source, "data/asr/config.json", "new template")
	apply(t, source, target)
	putFile(t, source, "themes/different.css", "new template")
	apply(t, source, target)
	expectFile(t, target, "themes/matching.css", "new template")
	expectFile(t, target, "themes/missing.css", "new template")
	expectFile(t, target, "themes/different.css", "user edit")
	expectFile(t, target, "data/asr/config.json", "old template")
}

func TestApplyProtectsEditMatchingNewTemplate(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "theme.css", "A")
	apply(t, source, target)

	putFile(t, target, "theme.css", "B")
	putFile(t, source, "theme.css", "B")
	unchanged := watchFiles(t, target, "theme.css")
	apply(t, source, target)
	if installed := installedManifest(t, target); !installed.Protected["theme.css"] || installed.Files["theme.css"] != "" {
		t.Fatalf("matching edit was not recorded as protected: %+v", installed)
	}

	putFile(t, source, "theme.css", "C")
	apply(t, source, target)
	unchanged()
	expectFile(t, target, "theme.css", "B")
}

func TestApplySameVersionDoesNotWrite(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "themes/default.css", "template")
	putFile(t, source, "themes/deleted.css", "template")
	if err := WriteManifest(source); err != nil {
		t.Fatal(err)
	}
	apply(t, source, target)
	deleted := filepath.Join(target, "themes/deleted.css")
	if err := os.Remove(deleted); err != nil {
		t.Fatal(err)
	}
	unchanged := watchFiles(t, target, "themes/default.css", manifestPath)
	apply(t, source, target)
	unchanged()
	if _, err := os.Lstat(deleted); !os.IsNotExist(err) {
		t.Fatalf("same version recreated the deleted file: %v", err)
	}

	// A directory scan would reject the symlink, and must be skipped.
	if err := os.Symlink("default.css", filepath.Join(source, "themes/added.css")); err != nil {
		putFile(t, source, "themes/added.css", "added")
	}
	apply(t, source, target)
	unchanged()
	for _, name := range []string{"themes/deleted.css", "themes/added.css"} {
		if _, err := os.Lstat(filepath.Join(target, name)); !os.IsNotExist(err) {
			t.Fatalf("same version installed %s: %v", name, err)
		}
	}
}

func TestApplyRecalculatesStalePackagedManifest(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "themes/default.css", "old template")
	if err := WriteManifest(source); err != nil {
		t.Fatal(err)
	}
	putFile(t, source, "themes/default.css", "new template")
	apply(t, source, target)
	expectFile(t, target, "themes/default.css", "new template")
}

func TestApplyRecalculatesInvalidPackagedManifest(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "theme.css", "old template")
	apply(t, source, target)
	invalid := bytes.Replace(readFile(t, target, manifestPath), []byte("theme.css"), []byte("other.css"), 1)
	putFile(t, source, manifestPath, string(invalid))
	putFile(t, source, "theme.css", "new template")
	apply(t, source, target)
	expectFile(t, target, "theme.css", "new template")
}

func TestApplyRetriesAlreadyUpdatedFile(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "a.css", "old template")
	apply(t, source, target)
	putFile(t, source, "a.css", "new template")
	putFile(t, source, "blocked/theme.css", "added template")
	putFile(t, target, "blocked", "user file")
	if err := Apply(source, target); err == nil {
		t.Fatal("expected a destination error")
	}
	expectFile(t, target, "a.css", "new template")
	unchanged := watchFiles(t, target, "a.css")
	if err := os.Remove(filepath.Join(target, "blocked")); err != nil {
		t.Fatal(err)
	}
	apply(t, source, target)
	unchanged()
	expectFile(t, target, "a.css", "new template")
	expectFile(t, target, "blocked/theme.css", "added template")

	putFile(t, source, "a.css", "next template")
	apply(t, source, target)
	expectFile(t, target, "a.css", "next template")
}

func TestApplyFallsBackWhenLinkFails(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "added.css", "added template")
	putFile(t, source, "existing.css", "old template")
	original := linkFile
	t.Cleanup(func() { linkFile = original })
	linkFile = func(root *os.Root, _, name string) error {
		if name == "existing.css" {
			if err := root.WriteFile(name, []byte("user file"), 0o644); err != nil {
				t.Fatal(err)
			}
		}
		return errors.New("hard links unavailable")
	}
	apply(t, source, target)
	expectFile(t, target, "added.css", "added template")
	expectFile(t, target, "existing.css", "user file")

	putFile(t, source, "existing.css", "new template")
	apply(t, source, target)
	expectFile(t, target, "existing.css", "user file")
}

func TestApplyFailureKeepsInstalledVersion(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "a.css", "old template")
	apply(t, source, target)
	before := installedManifest(t, target)

	putFile(t, source, "a.css", "new template")
	putFile(t, source, "blocked/theme.css", "added template")
	if err := WriteManifest(source); err != nil {
		t.Fatal(err)
	}
	packaged := installedManifest(t, source)
	putFile(t, target, "blocked", "user file")
	if err := Apply(source, target); err == nil {
		t.Fatal("expected a destination error")
	}
	expectFile(t, target, "a.css", "new template")
	expectFile(t, target, "blocked", "user file")
	partial := installedManifest(t, target)
	if partial.Version != before.Version || partial.Files["a.css"] != packaged.Files["a.css"] || partial.Files["blocked/theme.css"] != "" {
		t.Fatalf("unexpected manifest after failure: %+v", partial)
	}

	if err := os.Remove(filepath.Join(target, "blocked")); err != nil {
		t.Fatal(err)
	}
	putFile(t, target, "a.css", "old template")
	unchanged := watchFiles(t, target, "a.css")
	apply(t, source, target)
	expectFile(t, target, "blocked/theme.css", "added template")
	installed := installedManifest(t, target)
	if installed.Version != packaged.Version || !installed.Protected["a.css"] || installed.Files["a.css"] != "" {
		t.Fatalf("unexpected manifest after retry: %+v", installed)
	}
	putFile(t, source, "a.css", "next template")
	if err := WriteManifest(source); err != nil {
		t.Fatal(err)
	}
	apply(t, source, target)
	unchanged()
	expectFile(t, target, "a.css", "old template")
}

func TestApplyRetriesFirstInstall(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "a.css", "first template")
	putFile(t, source, "b.css", "first template")
	putFile(t, source, "blocked/theme.css", "first template")
	putFile(t, target, "b.css", "first template")
	putFile(t, target, "blocked", "user file")
	if err := WriteManifest(source); err != nil {
		t.Fatal(err)
	}
	packaged := installedManifest(t, source)
	if err := Apply(source, target); err == nil {
		t.Fatal("expected a destination error")
	}
	partial := installedManifest(t, target)
	if !validHash(partial.Version) || partial.Version == packaged.Version ||
		partial.Files["a.css"] != packaged.Files["a.css"] ||
		partial.Files["b.css"] != packaged.Files["b.css"] || partial.Protected["b.css"] {
		t.Fatalf("unexpected manifest after first install failed: %+v", partial)
	}

	if err := os.Remove(filepath.Join(target, "blocked")); err != nil {
		t.Fatal(err)
	}
	unchanged := watchFiles(t, target, "a.css", "b.css")
	apply(t, source, target)
	unchanged()
	if installed := installedManifest(t, target); installed.Version != packaged.Version {
		t.Fatalf("retry did not complete the first install: %+v", installed)
	}
	expectFile(t, target, "blocked/theme.css", "first template")
	putFile(t, source, "a.css", "next template")
	putFile(t, source, "b.css", "next template")
	if err := WriteManifest(source); err != nil {
		t.Fatal(err)
	}
	apply(t, source, target)
	expectFile(t, target, "a.css", "next template")
	expectFile(t, target, "b.css", "next template")
}

func TestApplyRecoversAfterManifestWriteFailure(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "theme.css", "old template")
	apply(t, source, target)
	before := installedManifest(t, target)

	putFile(t, source, "theme.css", "new template")
	putFile(t, source, "extra.css", "added template")
	original := persistManifest
	t.Cleanup(func() { persistManifest = original })
	persistManifest = func(root *os.Root, current manifest) error {
		if current.Files["theme.css"] != before.Files["theme.css"] && current.Version == before.Version {
			return errors.New("manifest directory is not writable")
		}
		return original(root, current)
	}
	if err := Apply(source, target); err == nil {
		t.Fatal("expected a manifest write error")
	}
	expectFile(t, target, "theme.css", "new template")
	if installed := installedManifest(t, target); installed.Version != before.Version {
		t.Fatalf("version advanced after a failed record: %+v", installed)
	}

	persistManifest = original
	unchanged := watchFiles(t, target, "theme.css")
	apply(t, source, target)
	unchanged()
	expectFile(t, target, "extra.css", "added template")
	if installed := installedManifest(t, target); installed.Protected["theme.css"] || installed.Files["theme.css"] == "" {
		t.Fatalf("official update was marked protected: %+v", installed)
	}

	putFile(t, source, "theme.css", "next template")
	apply(t, source, target)
	expectFile(t, target, "theme.css", "next template")
}

func TestApplyDoesNotFollowDestinationSymlink(t *testing.T) {
	source, target := t.TempDir(), t.TempDir()
	putFile(t, source, "themes/default.css", "old template")
	apply(t, source, target)
	putFile(t, target, "content/note.md", "old template")
	dst := filepath.Join(target, "themes/default.css")
	if err := os.Remove(dst); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(target, "content/note.md"), dst); err != nil {
		t.Skipf("cannot create a symbolic link: %v", err)
	}
	putFile(t, source, "themes/default.css", "new template")
	apply(t, source, target)
	expectFile(t, target, "content/note.md", "old template")
	if info, err := os.Lstat(dst); err != nil || info.Mode()&os.ModeSymlink == 0 {
		t.Fatalf("destination link did not survive: %v", err)
	}
}

func apply(t *testing.T, source, target string) {
	t.Helper()
	if err := Apply(source, target); err != nil {
		t.Fatal(err)
	}
}

func putFile(t *testing.T, root, name, content string) {
	t.Helper()
	path := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, root, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, name))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func installedManifest(t *testing.T, root string) manifest {
	t.Helper()
	var installed manifest
	if err := json.Unmarshal(readFile(t, root, manifestPath), &installed); err != nil {
		t.Fatal(err)
	}
	return installed
}

func expectFile(t *testing.T, root, name, want string) {
	t.Helper()
	if got := readFile(t, root, name); !bytes.Equal(got, []byte(want)) {
		t.Errorf("%s = %q, want %q", name, got, want)
	}
}

func watchFiles(t *testing.T, root string, names ...string) func() {
	t.Helper()
	stamp := time.Unix(1234567890, 0)
	original := make(map[string]os.FileInfo)
	for _, name := range names {
		path := filepath.Join(root, name)
		if err := os.Chtimes(path, stamp, stamp); err != nil {
			t.Fatal(err)
		}
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		original[path] = info
	}
	return func() {
		t.Helper()
		for path, before := range original {
			after, err := os.Stat(path)
			if err != nil {
				t.Fatal(err)
			}
			if !os.SameFile(before, after) || !before.ModTime().Equal(after.ModTime()) {
				t.Errorf("%s was rewritten", path)
			}
		}
	}
}

package runtimepath

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestDefaultDataDirOnMacAndLinux(t *testing.T) {
	placed := filepath.Join("synthetic", "Applications")
	support := filepath.Join("synthetic", "Library", "Application Support")
	for _, tc := range []struct {
		goos, placed, userDir, wantRoot string
	}{
		{"darwin", filepath.Join("AppTranslocation", "UUID", "d"), support, filepath.Join(support, "Karte")},
		{"linux", placed, "", placed},
	} {
		t.Run(tc.goos, func(t *testing.T) {
			root, dataDir, err := DefaultDataDir(tc.goos, tc.placed, tc.userDir)
			wantDataDir := filepath.Join(tc.wantRoot, "karte_data")
			if err != nil || root != tc.wantRoot || dataDir != wantDataDir {
				t.Fatalf("DefaultDataDir() = %q, %q, %v; want %q, %q, nil", root, dataDir, err, tc.wantRoot, wantDataDir)
			}
		})
	}
	if _, _, err := DefaultDataDir("darwin", placed, ""); err == nil {
		t.Fatal("expected missing Application Support error")
	}
	if _, _, err := DefaultDataDir("linux", filepath.Join(placed, "Karte.app", "Contents"), ""); !errors.Is(err, ErrUnsafeDataDir) {
		t.Fatalf("unsafe default error = %v", err)
	}
}

func TestMacLocationChecks(t *testing.T) {
	for _, tc := range []struct {
		path                   string
		translocated, inBundle bool
	}{
		{"/private/var/folders/mock/T/AppTranslocation/UUID/d", true, false},
		{"/private/var/folders/mock/T/AppTranslocation/UUID/d/Karte.app/Contents/MacOS", true, true},
		{"/Applications/Karte.app/Contents/MacOS", false, true},
		{"/Applications/Karte.app", false, true},
		{"/Applications/karte_data", false, false},
		{"/Users/me/Downloads", false, false},
		{"/Users/me/AppTranslocation-backup/Karte.appdata", false, false},
	} {
		if got := Translocated(tc.path); got != tc.translocated {
			t.Errorf("Translocated(%q) = %v; want %v", tc.path, got, tc.translocated)
		}
		if got := InsideAppBundle(tc.path); got != tc.inBundle {
			t.Errorf("InsideAppBundle(%q) = %v; want %v", tc.path, got, tc.inBundle)
		}
	}
}

func TestConfiguredDataDirIgnoresProtectedLocations(t *testing.T) {
	for _, name := range []string{"AppTranslocation", "Karte.app"} {
		t.Run(name, func(t *testing.T) {
			placed := t.TempDir()
			target := filepath.Join(placed, name, "existing")
			if err := os.MkdirAll(target, 0o755); err != nil {
				t.Fatal(err)
			}
			config := filepath.Join(placed, DataDirConfigName)
			if err := os.WriteFile(config, []byte(target+"\n"), 0o644); err != nil {
				t.Fatal(err)
			}
			if got, configured, err := ConfiguredDataDir(placed); got != "" || configured || !errors.Is(err, ErrUnsafeDataDir) {
				t.Fatalf("protected pointer = %q, %v, %v", got, configured, err)
			}
			corrupt := "content\n" + target + "\n"
			if err := os.WriteFile(config, []byte(corrupt), 0o644); err != nil {
				t.Fatal(err)
			}
			if got, recovered, err := RecoverConfiguredDataDir(placed); got != "" || recovered || !errors.Is(err, ErrUnsafeDataDir) {
				t.Fatalf("recovered protected pointer = %q, %v, %v", got, recovered, err)
			}
			raw, err := os.ReadFile(config)
			if err != nil || string(raw) != corrupt {
				t.Fatalf("protected pointer was changed: %q, %v", raw, err)
			}
		})
	}
}

func TestCheckDataDirRejectsProtectedSymlinkParent(t *testing.T) {
	root := t.TempDir()
	bundle := filepath.Join(root, "Karte.app")
	if err := os.Mkdir(bundle, 0o755); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(root, "alias")
	if err := os.Symlink(bundle, alias); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("cannot create symlink: %v", err)
		}
		t.Fatal(err)
	}
	if err := CheckDataDir(filepath.Join(alias, "new", "karte_data")); !errors.Is(err, ErrUnsafeDataDir) {
		t.Fatalf("protected symlink error = %v", err)
	}
}

func TestMigrateMacDataDir(t *testing.T) {
	for _, tc := range []struct {
		name, placement, existing string
		copied                    bool
	}{
		{"copy", "Applications", "", true},
		{"temporary", filepath.Join("AppTranslocation", "UUID", "d"), "", false},
		{"bundle", filepath.Join("Karte.app", "Contents"), "", false},
		{"existing", "Applications", "keep me", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			root := t.TempDir()
			placed := filepath.Join(root, tc.placement)
			legacy := filepath.Join(placed, "karte_data")
			dest := filepath.Join(root, "Library", "Application Support", "Karte", "karte_data")
			const filename = "note.md"
			const original = "synthetic note"
			if err := os.MkdirAll(legacy, 0o755); err != nil {
				t.Fatal(err)
			}
			if err := os.WriteFile(filepath.Join(legacy, filename), []byte(original), 0o644); err != nil {
				t.Fatal(err)
			}
			if tc.existing != "" {
				if err := os.MkdirAll(dest, 0o755); err != nil {
					t.Fatal(err)
				}
				if err := os.WriteFile(filepath.Join(dest, filename), []byte(tc.existing), 0o644); err != nil {
					t.Fatal(err)
				}
			}
			copied, err := MigrateMacDataDir(placed, dest)
			if err != nil || copied != tc.copied {
				t.Fatalf("migration copied = %v, error = %v; want %v, nil", copied, err, tc.copied)
			}
			if data, err := os.ReadFile(filepath.Join(legacy, filename)); err != nil || string(data) != original {
				t.Fatalf("legacy data = %q, %v; want %q, nil", data, err, original)
			}
			want := tc.existing
			if tc.copied {
				want = original
			}
			if want == "" {
				if _, err := os.Stat(dest); !os.IsNotExist(err) {
					t.Fatalf("destination should be absent: %v", err)
				}
			} else if data, err := os.ReadFile(filepath.Join(dest, filename)); err != nil || string(data) != want {
				t.Fatalf("destination data = %q, %v; want %q, nil", data, err, want)
			}
		})
	}
}

func TestMigrateLegacyDataDirPreservesSymlinks(t *testing.T) {
	root := t.TempDir()
	legacy := filepath.Join(root, "legacy")
	dest := filepath.Join(root, "dest")
	if err := os.MkdirAll(legacy, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacy, "note.md"), []byte("synthetic"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("note.md", filepath.Join(legacy, "link")); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("cannot create symlink: %v", err)
		}
		t.Fatal(err)
	}
	copied, err := MigrateLegacyDataDir(legacy, dest)
	if err != nil || !copied {
		t.Fatalf("migration copied = %v, error = %v", copied, err)
	}
	got, err := os.Readlink(filepath.Join(dest, "link"))
	if err != nil || got != "note.md" {
		t.Fatalf("copied symlink = %q, %v; want note.md", got, err)
	}
	if data, err := os.ReadFile(filepath.Join(dest, "link")); err != nil || string(data) != "synthetic" {
		t.Fatalf("followed copied symlink = %q, %v", data, err)
	}
	if _, err := os.Lstat(filepath.Join(legacy, "link")); err != nil {
		t.Fatalf("legacy symlink was changed: %v", err)
	}
}

func TestDefaultDataDirUsesLocalAppDataOnWindows(t *testing.T) {
	localAppData := filepath.Join(`C:\`, "Users", "karte", "AppData", "Local")
	root, dataDir, err := DefaultDataDir("windows", filepath.Join(`C:\`, "Apps", "Karte"), localAppData)
	if err != nil {
		t.Fatal(err)
	}
	if want := filepath.Join(localAppData, "Karte"); root != want {
		t.Fatalf("root = %q, want %q", root, want)
	}
	if want := filepath.Join(localAppData, "Karte", "karte_data"); dataDir != want {
		t.Fatalf("dataDir = %q, want %q", dataDir, want)
	}
}

func TestDefaultDataDirRequiresLocalAppDataOnWindows(t *testing.T) {
	if _, _, err := DefaultDataDir("windows", `C:\Apps\Karte`, ""); err == nil {
		t.Fatal("expected missing LOCALAPPDATA error")
	}
}

func TestConfiguredDataDirResolvesAbsoluteAndRelativePaths(t *testing.T) {
	placed := t.TempDir()
	absolute := filepath.Join(t.TempDir(), "personal context")
	configPath := filepath.Join(placed, DataDirConfigName)
	if err := os.WriteFile(configPath, []byte(absolute+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, configured, err := ConfiguredDataDir(placed)
	if err != nil {
		t.Fatal(err)
	}
	if !configured || got != absolute {
		t.Fatalf("ConfiguredDataDir() = %q, %v; want %q, true", got, configured, absolute)
	}

	if err := os.WriteFile(configPath, []byte(filepath.Join("..", "shared")), 0o644); err != nil {
		t.Fatal(err)
	}
	got, configured, err = ConfiguredDataDir(placed)
	if err != nil {
		t.Fatal(err)
	}
	want, err := filepath.Abs(filepath.Join(placed, "..", "shared"))
	if err != nil {
		t.Fatal(err)
	}
	if !configured || got != want {
		t.Fatalf("ConfiguredDataDir() = %q, %v; want %q, true", got, configured, want)
	}
}

func TestConfiguredDataDirRejectsEmptyOrMultilineConfig(t *testing.T) {
	placed := t.TempDir()
	configPath := filepath.Join(placed, DataDirConfigName)
	for _, value := range []string{"", "one\ntwo\n"} {
		if err := os.WriteFile(configPath, []byte(value), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, configured, err := ConfiguredDataDir(placed); !configured || err == nil {
			t.Fatalf("ConfiguredDataDir(%q) configured=%v err=%v; want configured error", value, configured, err)
		}
	}
}

func TestConfiguredDataDirReportsMissingConfig(t *testing.T) {
	if got, configured, err := ConfiguredDataDir(t.TempDir()); err != nil || configured || got != "" {
		t.Fatalf("ConfiguredDataDir() = %q, %v, %v; want empty, false, nil", got, configured, err)
	}
}

func TestWriteConfiguredDataDirIsAtomicAndSingleLine(t *testing.T) {
	placed := t.TempDir()
	dataDir := t.TempDir()
	got, err := WriteConfiguredDataDir(placed, dataDir)
	if err != nil {
		t.Fatal(err)
	}
	if got != dataDir {
		t.Fatalf("WriteConfiguredDataDir() = %q，want %q", got, dataDir)
	}
	raw, err := os.ReadFile(filepath.Join(placed, DataDirConfigName))
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != dataDir+"\n" {
		t.Fatalf("pointer = %q，want one absolute path", raw)
	}
	if _, err := WriteConfiguredDataDir(placed, "one\ntwo"); err == nil {
		t.Fatal("multiline data directory was accepted")
	}
}

func TestRecoverConfiguredDataDirRepairsUniqueAbsoluteDirectory(t *testing.T) {
	placed := t.TempDir()
	dataDir := t.TempDir()
	configPath := filepath.Join(placed, DataDirConfigName)
	corrupt := "content\ndata\nlog\npublic\nthemes\n" + dataDir + "\n"
	if err := os.WriteFile(configPath, []byte(corrupt), 0o644); err != nil {
		t.Fatal(err)
	}
	got, recovered, err := RecoverConfiguredDataDir(placed)
	if err != nil {
		t.Fatal(err)
	}
	if !recovered || got != dataDir {
		t.Fatalf("RecoverConfiguredDataDir() = %q，%v，want %q，true", got, recovered, dataDir)
	}
	raw, err := os.ReadFile(configPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(raw) != dataDir+"\n" {
		t.Fatalf("repaired pointer = %q", raw)
	}
}

func TestRecoverConfiguredDataDirRejectsAmbiguousDirectories(t *testing.T) {
	placed := t.TempDir()
	first := t.TempDir()
	second := t.TempDir()
	configPath := filepath.Join(placed, DataDirConfigName)
	if err := os.WriteFile(configPath, []byte(first+"\n"+second+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, recovered, err := RecoverConfiguredDataDir(placed); err == nil || recovered {
		t.Fatalf("ambiguous pointer recovered=%v err=%v", recovered, err)
	}
}

func TestRuntimePIDLifecycleDoesNotRemoveNewerOwner(t *testing.T) {
	dataDir := t.TempDir()
	path, err := WriteRuntimePID(dataDir, 101)
	if err != nil {
		t.Fatal(err)
	}
	if got, err := ReadRuntimePID(dataDir); err != nil || got != 101 {
		t.Fatalf("ReadRuntimePID() = %d, %v; want 101, nil", got, err)
	}
	if _, err := WriteRuntimePID(dataDir, 202); err != nil {
		t.Fatal(err)
	}
	if err := RemoveRuntimePID(dataDir, 101); err != nil {
		t.Fatal(err)
	}
	if got, err := ReadRuntimePID(dataDir); err != nil || got != 202 {
		t.Fatalf("older owner removed marker: pid=%d err=%v", got, err)
	}
	if err := RemoveRuntimePID(dataDir, 202); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("runtime marker still exists: %v", err)
	}
}

func TestMigrateLegacyDataDirCopiesWithoutDeletingSource(t *testing.T) {
	root := t.TempDir()
	legacy := filepath.Join(root, "portable", "karte_data")
	destination := filepath.Join(root, "local", "Karte", "karte_data")
	if err := os.MkdirAll(filepath.Join(legacy, "content", "日本語"), 0o755); err != nil {
		t.Fatal(err)
	}
	sourceFile := filepath.Join(legacy, "content", "日本語", "メモ.md")
	if err := os.WriteFile(sourceFile, []byte("# retained\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	migrated, err := MigrateLegacyDataDir(legacy, destination)
	if err != nil {
		t.Fatal(err)
	}
	if !migrated {
		t.Fatal("expected migration")
	}
	if _, err := os.Stat(sourceFile); err != nil {
		t.Fatalf("legacy source was removed: %v", err)
	}
	content, err := os.ReadFile(filepath.Join(destination, "content", "日本語", "メモ.md"))
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != "# retained\n" {
		t.Fatalf("unexpected migrated content: %q", content)
	}

	migrated, err = MigrateLegacyDataDir(legacy, destination)
	if err != nil {
		t.Fatal(err)
	}
	if migrated {
		t.Fatal("existing destination must not be overwritten")
	}
}

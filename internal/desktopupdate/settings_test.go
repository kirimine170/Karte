package desktopupdate

import (
	"path/filepath"
	"testing"
	"time"
)

func TestSettings(t *testing.T) {
	base := t.TempDir()
	t.Setenv("HOME", base)
	t.Setenv("AppData", base)
	t.Setenv("XDG_CONFIG_HOME", base)

	now := time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC)
	settings, err := ReadSettings()
	if err != nil || !settings.Due(now) || !settings.Notify("0.9.0") {
		t.Fatalf("initial settings = %+v, %v", settings, err)
	}
	settings.LastCheck = now
	if err := settings.Save(); err != nil {
		t.Fatal(err)
	}
	settings.Dismissed = "0.9.0-rc.2"
	if err := settings.Save(); err != nil {
		t.Fatal(err)
	}
	got, err := ReadSettings()
	if err != nil || !got.LastCheck.Equal(now) || got.Dismissed != settings.Dismissed {
		t.Fatalf("read settings = %+v, %v", got, err)
	}
	if got.Due(now.Add(23*time.Hour)) || !got.Due(now.Add(24*time.Hour)) || !got.Due(now.Add(-time.Hour)) {
		t.Error("unexpected check schedule")
	}
	if got.Notify("0.9.0-rc.1") || got.Notify("0.9.0-rc.2+rebuild") || !got.Notify("0.9.0") {
		t.Error("unexpected notification after dismissal")
	}
	dir, err := configDir()
	relative, relErr := filepath.Rel(base, dir)
	if err != nil || relErr != nil || !filepath.IsLocal(relative) {
		t.Fatalf("settings location outside test directory: %q, %v, %v", dir, err, relErr)
	}
}

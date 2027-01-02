package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"karte/internal/buildinfo"
	"karte/internal/desktopupdate"
)

func TestAutoUpdateCheckSetting(t *testing.T) {
	base := t.TempDir()
	t.Setenv("HOME", base)
	t.Setenv("AppData", base)
	t.Setenv("XDG_CONFIG_HOME", base)
	previous := buildinfo.Version
	buildinfo.Version = "0.9.0"
	t.Cleanup(func() { buildinfo.Version = previous })

	release := desktopupdate.Release{
		Schema:      1,
		Version:     "0.9.1",
		Tag:         "v0.9.1",
		Commit:      strings.Repeat("a", 40),
		PublishedAt: time.Date(2027, 1, 2, 0, 0, 0, 0, time.UTC),
		NotesURL:    "https://github.com/kirimine170/Karte/releases/tag/v0.9.1",
		Assets: map[string]desktopupdate.Asset{
			runtime.GOOS + "-" + runtime.GOARCH: {
				Name: "Karte.zip", URL: "https://karte.hacksick.com/Karte.zip",
				Size: 100, SHA256: strings.Repeat("a", 64),
			},
		},
	}
	requests := 0
	status := http.StatusOK
	offline := false
	client := desktopupdate.Client{Transport: updateTestTransport(func(req *http.Request) (*http.Response, error) {
		requests++
		if offline {
			return nil, errors.New("offline")
		}
		data, err := json.Marshal(release)
		if err != nil {
			return nil, err
		}
		return &http.Response{
			StatusCode: status,
			Body:       io.NopCloser(strings.NewReader(string(data))),
			Header:     make(http.Header),
			Request:    req,
		}, nil
	})}
	app := &App{}
	app.updates.client = client
	enabled, err := app.GetAutoUpdateCheck()
	if err != nil || !enabled {
		t.Fatalf("default automatic check = %v, %v", enabled, err)
	}
	if err := app.SetAutoUpdateCheck(false); err != nil {
		t.Fatal(err)
	}

	app = &App{}
	app.updates.client = client
	enabled, err = app.GetAutoUpdateCheck()
	if err != nil || enabled {
		t.Fatalf("automatic check after restart = %v, %v", enabled, err)
	}
	if got := app.CheckForUpdate(false); got.Status != "skipped" || requests != 0 {
		t.Fatalf("disabled check = %+v, requests = %d", got, requests)
	}
	settings, err := desktopupdate.ReadSettings()
	if err != nil || !settings.LastCheck.IsZero() {
		t.Fatalf("disabled check changed settings = %+v, %v", settings, err)
	}

	if got := app.CheckForUpdate(true); got.Status != "available" || got.Version != release.Version || requests != 1 {
		t.Fatalf("manual check = %+v, requests = %d", got, requests)
	}
	if err := app.DismissUpdate(release.Version); err != nil {
		t.Fatal(err)
	}
	offline = true
	if got := app.CheckForUpdate(true); got.Status != "failed" {
		t.Fatalf("offline manual check = %+v", got)
	}
	offline = false
	status = http.StatusNotFound
	if got := app.CheckForUpdate(true); got.Status != "unpublished" {
		t.Fatalf("unpublished manual check = %+v", got)
	}
	status = http.StatusOK
	if got := app.CheckForUpdate(true); got.Status != "available" {
		t.Fatalf("manual check after unpublished = %+v", got)
	}
	buildinfo.Version = release.Version
	if got := app.CheckForUpdate(true); got.Status != "current" {
		t.Fatalf("current manual check = %+v", got)
	}
	buildinfo.Version = "0.9.0"

	before := requests
	app = &App{}
	app.updates.client = client
	if got := app.CheckForUpdate(false); got.Status != "skipped" || requests != before {
		t.Fatalf("automatic check after manual checks = %+v, requests = %d", got, requests)
	}
	settings, err = desktopupdate.ReadSettings()
	if err != nil || !settings.AutoCheckDisabled || settings.Dismissed != release.Version {
		t.Fatalf("saved settings = %+v, %v", settings, err)
	}
	settings.LastCheck = time.Now().Add(-24 * time.Hour)
	if err := settings.Save(); err != nil {
		t.Fatal(err)
	}
	if got := app.CheckForUpdate(false); got.Status != "skipped" || requests != before {
		t.Fatalf("disabled check after 24 hours = %+v, requests = %d", got, requests)
	}

	if err := app.SetAutoUpdateCheck(true); err != nil {
		t.Fatal(err)
	}
	if got := app.CheckForUpdate(false); got.Status != "available" || requests != before+1 {
		t.Fatalf("reenabled automatic check = %+v, requests = %d", got, requests)
	}
	if got := app.CheckForUpdate(false); got.Status != "available" || requests != before+1 {
		t.Fatalf("cached automatic check = %+v", got)
	}
	if err := app.SetAutoUpdateCheck(false); err != nil {
		t.Fatal(err)
	}
	if got := app.CheckForUpdate(false); got.Status != "skipped" || requests != before+1 {
		t.Fatalf("cached check while disabled = %+v", got)
	}
}

func TestAutoUpdateCheckWithLegacyAndInvalidSettings(t *testing.T) {
	base := t.TempDir()
	t.Setenv("HOME", base)
	t.Setenv("AppData", base)
	t.Setenv("XDG_CONFIG_HOME", base)
	config, err := os.UserConfigDir()
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(config, "Karte")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(dir, "update.json")
	if err := os.WriteFile(file, []byte(`{"last_check":"2027-01-02T00:00:00Z"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	app := &App{}
	if enabled, err := app.GetAutoUpdateCheck(); err != nil || !enabled {
		t.Fatalf("legacy setting = %v, %v", enabled, err)
	}
	if err := os.WriteFile(file, []byte("{"), 0o600); err != nil {
		t.Fatal(err)
	}
	app.updates.client = desktopupdate.Client{Transport: updateTestTransport(func(*http.Request) (*http.Response, error) {
		t.Error("unexpected automatic request")
		return nil, errors.New("offline")
	})}
	if _, err := app.GetAutoUpdateCheck(); err == nil {
		t.Error("expected read error")
	}
	if err := app.SetAutoUpdateCheck(false); err == nil {
		t.Error("expected save error")
	}
	if got := app.CheckForUpdate(false); got.Status != "skipped" {
		t.Errorf("automatic check with invalid settings = %+v", got)
	}
}

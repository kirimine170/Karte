package main

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"runtime"
	"strings"
	"testing"
	"time"

	"karte/internal/buildinfo"
	"karte/internal/desktopupdate"
)

type updateTestTransport func(*http.Request) (*http.Response, error)

func (f updateTestTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestRestoreUpdateOfferAfterRestart(t *testing.T) {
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
	restart := func() *App {
		a := &App{}
		a.updates.client = client
		return a
	}
	app := restart()
	first := app.CheckForUpdate(false)
	if first.Status != "available" || !first.Notify || !first.Downloadable {
		t.Fatalf("first check = %+v", first)
	}

	app = restart()
	if got := app.CheckForUpdate(false); got != first {
		t.Fatalf("restored check = %+v, want %+v", got, first)
	}
	if app.updates.offer.Assets[runtime.GOOS+"-"+runtime.GOARCH].Name != "Karte.zip" {
		t.Fatal("download information was not restored")
	}
	if err := app.DismissUpdate("0.9.1"); err != nil {
		t.Fatal(err)
	}
	app = restart()
	if got := app.CheckForUpdate(false); got.Status != "available" || got.Notify || got.Version != "0.9.1" {
		t.Fatalf("dismissed check = %+v", got)
	}
	if requests != 1 {
		t.Fatalf("requests within 24 hours = %d, want 1", requests)
	}

	offline = true
	if got := app.CheckForUpdate(true); got.Status != "failed" {
		t.Fatalf("offline check = %+v", got)
	}
	app = restart()
	if got := app.CheckForUpdate(false); got.Status != "available" || got.Notify {
		t.Fatalf("restored check after failure = %+v", got)
	}
	offline = false

	buildinfo.Version = "0.9.1"
	if got := restart().CheckForUpdate(false); got.Status != "skipped" {
		t.Fatalf("check after upgrading = %+v", got)
	}
	buildinfo.Version = "0.9.0"

	settings, err := desktopupdate.ReadSettings()
	if err != nil || settings.LastOffer == nil {
		t.Fatalf("saved settings = %+v, %v", settings, err)
	}
	saved := *settings.LastOffer
	invalid := saved
	invalid.NotesURL = "https://example.com/invalid"
	settings.LastOffer = &invalid
	if err := settings.Save(); err != nil {
		t.Fatal(err)
	}
	if got := restart().CheckForUpdate(false); got.Status != "skipped" {
		t.Fatalf("invalid saved offer = %+v", got)
	}
	settings.LastOffer = &saved
	settings.LastCheck = time.Now().Add(-24 * time.Hour)
	if err := settings.Save(); err != nil {
		t.Fatal(err)
	}

	for _, nextStatus := range []int{http.StatusOK, http.StatusNotFound} {
		want := "current"
		status = nextStatus
		buildinfo.Version = "0.9.1"
		if status == http.StatusNotFound {
			want = "unpublished"
			buildinfo.Version = "0.9.0"
		}
		app = restart()
		settings.LastOffer = &saved
		settings.LastCheck = time.Now().Add(-24 * time.Hour)
		if err := settings.Save(); err != nil {
			t.Fatal(err)
		}
		if got := app.CheckForUpdate(false); got.Status != want {
			t.Fatalf("due check = %+v, want %s", got, want)
		}
		buildinfo.Version = "0.9.0"
		if got := restart().CheckForUpdate(false); got.Status != "skipped" {
			t.Fatalf("cleared offer restored = %+v", got)
		}
	}
}

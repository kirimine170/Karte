package main

import (
	"runtime"

	"karte/internal/buildinfo"
)

type AppVersion struct {
	Version string `json:"version"`
	Commit  string `json:"commit"`
	OS      string `json:"os"`
	Arch    string `json:"arch"`
}

func (a *App) GetAppVersion() AppVersion {
	return AppVersion{
		Version: buildinfo.Version,
		Commit:  buildinfo.Commit,
		OS:      runtime.GOOS,
		Arch:    runtime.GOARCH,
	}
}

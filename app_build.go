package main

import (
	"fmt"
	"strings"

	"karte/internal/sitebuild"
)

// BuildSite builds the static site
func (a *App) BuildSite() error {
	if strings.TrimSpace(a.dataDir) == "" {
		return fmt.Errorf("data directory is not initialized")
	}
	return sitebuild.Build(a.dataDir)
}

// InitProject initializes a new Karte project
func (a *App) InitProject() error {
	return sitebuild.InitProject(a.root)
}

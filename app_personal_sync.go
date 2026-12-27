package main

import (
	"context"
	"errors"
	"os/exec"
	"runtime"

	"karte/internal/personalsync"
)

func (a *App) personalContext() context.Context {
	if a.ctx != nil {
		return a.ctx
	}
	return context.Background()
}

func (a *App) PersonalStatus() (personalsync.Status, error) {
	return a.personal.Status(a.dataDir)
}

func (a *App) TestPersonal(base, id, key string) error {
	return a.personal.Test(a.personalContext(), a.dataDir, base, id, key)
}

func (a *App) SavePersonal(base, id, key string) (personalsync.Status, error) {
	return a.personal.Save(a.personalContext(), a.dataDir, base, id, key)
}

func (a *App) DisconnectPersonal() (personalsync.Status, error) {
	return a.personal.Disconnect(a.dataDir)
}

func (a *App) SyncPersonal() (personalsync.Status, error) {
	return a.personal.Sync(a.personalContext(), a.dataDir)
}

// SavePersonalNote edits only the local mirror. SyncPersonal handles remote versions.
func (a *App) SavePersonalNote(path, previous, body string) error {
	return a.personal.SaveBody(a.dataDir, path, previous, body)
}

func (a *App) OpenPersonalFolder() error {
	dir, err := a.personal.Folder(a.dataDir)
	if err != nil {
		return err
	}
	opener := "xdg-open"
	switch runtime.GOOS {
	case "darwin":
		opener = "open"
	case "windows":
		opener = "explorer.exe"
	}
	cmd := exec.Command(opener, dir)
	if err := cmd.Start(); err != nil {
		return errors.New("Personal のフォルダを開けませんでした．")
	}
	go func() { _ = cmd.Wait() }()
	return nil
}

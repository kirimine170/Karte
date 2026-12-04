package main

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"karte/internal/foldersync"
	"karte/internal/googlesync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (a *App) GoogleFolderTargets() ([]foldersync.Target, error) {
	return foldersync.List(a.dataDir)
}

func (a *App) AddGoogleFolder(name, input string) error {
	if _, err := foldersync.ParseFolder(name, input); err != nil {
		return err
	}
	a.googleDriveMu.Lock()
	defer a.googleDriveMu.Unlock()
	drive, account, err := a.googleSession.FolderAccess(a.ctx)
	if errors.Is(err, googlesync.ErrFolderScope) {
		err = a.googleSession.GrantFolderAccess(a.ctx, func(url string) {
			runtime.BrowserOpenURL(a.ctx, url)
		})
		if err != nil {
			return err
		}
		drive, account, err = a.googleSession.FolderAccess(a.ctx)
	}
	if err != nil {
		return err
	}
	if err := foldersync.Add(a.ctx, a.dataDir, name, input, account, drive); err != nil {
		return err
	}
	targets, err := foldersync.List(a.dataDir)
	if err != nil {
		return err
	}
	for _, target := range targets {
		if target.Name == name {
			return a.syncFolder(a.ctx, target)
		}
	}
	return errors.New("共有フォルダが見つかりません")
}

func (a *App) SetGoogleFolderEnabled(name string, enabled bool) error {
	a.googleDriveMu.Lock()
	defer a.googleDriveMu.Unlock()
	var account string
	if enabled {
		var err error
		_, account, err = a.googleSession.FolderAccess(a.ctx)
		if err != nil {
			return err
		}
	}
	return foldersync.SetEnabled(a.dataDir, name, account, enabled)
}

func (a *App) RemoveGoogleFolder(name string) error {
	a.googleDriveMu.Lock()
	defer a.googleDriveMu.Unlock()
	return foldersync.Remove(a.dataDir, name)
}

func (a *App) SyncGoogleFolder(name string) error {
	a.googleDriveMu.Lock()
	defer a.googleDriveMu.Unlock()
	targets, err := a.GoogleFolderTargets()
	if err != nil {
		return err
	}
	for _, target := range targets {
		if target.Name == name {
			return a.syncFolder(a.ctx, target)
		}
	}
	return errors.New("共有フォルダが見つかりません")
}

func (a *App) syncFolder(ctx context.Context, target foldersync.Target) error {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	drive, account, err := a.googleSession.FolderAccess(ctx)
	if err != nil {
		return err
	}
	if all, listErr := foldersync.List(a.dataDir); listErr == nil {
		// Only the first of two overlapping folders syncs, so the same Drive files are never mirrored twice.
		var earlier []foldersync.Target
		for _, other := range all {
			if other.Name == target.Name {
				break
			}
			if other.Enabled && other.Account == account {
				earlier = append(earlier, other)
			}
		}
		overlap := foldersync.CheckOverlap(ctx, drive, target.FolderID, earlier)
		var overlapErr *foldersync.OverlapError
		if errors.As(overlap, &overlapErr) {
			message := "同期を止めました：" + overlapErr.Error()
			if saveErr := foldersync.SetError(a.dataDir, target.Name, message); saveErr != nil {
				return errors.Join(overlapErr, saveErr)
			}
			return errors.New(message)
		}
		if overlap != nil {
			return overlap
		}
	}
	changed, err := foldersync.Sync(ctx, a.dataDir, target, account, drive)
	if len(changed) > 0 {
		a.emitEvent("file-changed", changed)
	}
	return err
}

func (a *App) runGoogleFolders(ctx context.Context) {
	if !a.googleDriveMu.TryLock() {
		return
	}
	defer a.googleDriveMu.Unlock()
	if status, _ := a.googleSession.Status(); !status.Connected {
		return
	}
	targets, err := a.GoogleFolderTargets()
	if err != nil {
		runtime.EventsEmit(ctx, "google-folder-sync", err.Error())
		return
	}
	// Bound the shared pass so the next personal sync can run.
	pass, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	var messages []string
	ran := false
	for _, target := range targets {
		if pass.Err() != nil {
			break
		}
		if target.Enabled {
			ran = true
			if err := a.syncFolder(pass, target); err != nil {
				messages = append(messages, fmt.Sprintf("%s: %v", target.Name, err))
			}
		}
	}
	if ran && ctx.Err() == nil {
		runtime.EventsEmit(ctx, "google-folder-sync", strings.Join(messages, " ／ "))
	}
}

package main

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"time"

	"karte/internal/googlesync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (a *App) GoogleAccountStatus() (googlesync.Status, error) {
	return a.googleStatus(a.googleSession.Status())
}

func (a *App) GoogleClientConfigStatus() (googlesync.Status, error) {
	return a.googleStatus(a.googleSession.ClientConfigStatus())
}

func (a *App) RetryGoogleKeychain() (googlesync.Status, error) {
	status, err := a.googleSession.RetryKeychain()
	if err == nil && status.Connected && a.dataDir != "" {
		a.googleDriveMu.Lock()
		if a.googleAutoSync.Load() == nil {
			a.autoEnableGoogleSync(a.ctx)
		}
		a.googleDriveMu.Unlock()
		return a.GoogleAccountStatus()
	}
	return a.googleStatus(status, err)
}

func (a *App) googleStatus(status googlesync.Status, err error) (googlesync.Status, error) {
	if status.Connected {
		status.AutoSync = a.googleAutoSync.Load()
	}
	if err == nil && status.ClientStorage && !status.KeychainDenied && !status.ClientConfigPending && !status.Connected && !status.ClientSaved && a.dataDir != "" {
		_, markerErr := os.Stat(a.googleGuidePath())
		status.ShowGuide = os.IsNotExist(markerErr)
	}
	return status, err
}

func (a *App) SignInGoogle() (googlesync.Status, error) {
	status, err := a.googleSession.SignIn(a.ctx, func(url string) {
		runtime.BrowserOpenURL(a.ctx, url)
	})
	if errors.Is(err, googlesync.ErrKeychainDenied) {
		return a.GoogleAccountStatus()
	}
	if err == nil && a.dataDir != "" {
		_ = a.DismissGoogleLoginGuide()
		a.googleDriveMu.Lock()
		defer a.googleDriveMu.Unlock()
		status.AutoSync = a.autoEnableGoogleSync(a.ctx)
	}
	return status, err
}

func (a *App) SaveGoogleClientConfig(id, secret string) (googlesync.Status, error) {
	if err := a.googleSession.SaveClientConfig(googlesync.Config{ClientID: id, ClientSecret: secret}); err != nil {
		if errors.Is(err, googlesync.ErrKeychainDenied) {
			return a.GoogleAccountStatus()
		}
		return googlesync.Status{}, err
	}
	return a.GoogleAccountStatus()
}

func (a *App) ClearGoogleClientConfig() (googlesync.Status, error) {
	if err := a.googleSession.ClearClientConfig(); err != nil {
		if errors.Is(err, googlesync.ErrKeychainDenied) {
			return a.GoogleAccountStatus()
		}
		return googlesync.Status{}, err
	}
	return a.GoogleAccountStatus()
}

func (a *App) googleGuidePath() string {
	return filepath.Join(a.dataDir, ".mdsys", "google-guide-seen")
}

func (a *App) DismissGoogleLoginGuide() error {
	if a.dataDir == "" {
		return os.ErrNotExist
	}
	path := a.googleGuidePath()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, nil, 0o600)
}

func (a *App) SignOutGoogle() error {
	a.googleDriveMu.Lock()
	defer a.googleDriveMu.Unlock()
	if err := a.googleSession.SignOut(); err != nil {
		return err
	}
	a.googleAutoSync.Store(nil)
	return nil
}

func (a *App) GoogleDecisionSyncStatus() (googlesync.SyncStatus, error) {
	return googlesync.WorkspaceSyncStatus(a.dataDir)
}

func (a *App) SetGoogleDecisionSync(name string, enabled bool) (googlesync.SyncStatus, error) {
	a.googleDriveMu.Lock()
	defer a.googleDriveMu.Unlock()
	status, err := a.googleSession.SetWorkspaceSync(a.dataDir, name, enabled)
	if err == nil {
		a.googleAutoSync.Store(nil)
	}
	return status, err
}

func (a *App) SyncGoogleDecisions() (googlesync.SyncStatus, error) {
	a.googleDriveMu.Lock()
	defer a.googleDriveMu.Unlock()
	return a.syncGoogleDecisions(a.ctx)
}

func (a *App) syncGoogleDecisions(ctx context.Context) (googlesync.SyncStatus, error) {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	return a.googleSession.SyncWorkspace(ctx, a.dataDir)
}

func (a *App) autoEnableGoogleSync(ctx context.Context) *googlesync.AutoSyncResult {
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	result, err := a.googleSession.AutoEnableSync(ctx, a.dataDir)
	if errors.Is(err, googlesync.ErrSignedOut) || errors.Is(err, googlesync.ErrKeychainDenied) {
		return nil
	}
	if err != nil {
		result = googlesync.AutoSyncResult{State: "error", Error: err.Error()}
	}
	a.googleAutoSync.Store(&result)
	return &result
}

func (a *App) emitKeychainDenied(ctx context.Context) {
	if status, _ := a.googleSession.Status(); status.KeychainDenied && ctx.Err() == nil {
		runtime.EventsEmit(ctx, "google-account-status")
	}
}

func (a *App) runGoogleDecisionSync(ctx context.Context) {
	a.googleDriveMu.Lock()
	var setup *googlesync.AutoSyncResult
	if status, _ := a.googleSession.Status(); status.Connected && a.googleAutoSync.Load() == nil {
		setup = a.autoEnableGoogleSync(ctx)
	}
	a.googleDriveMu.Unlock()
	if setup != nil && ctx.Err() == nil {
		runtime.EventsEmit(ctx, "google-sync-setup")
	} else {
		a.emitKeychainDenied(ctx)
	}
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for {
		if a.googleDriveMu.TryLock() {
			status, err := a.syncGoogleDecisions(ctx)
			a.googleDriveMu.Unlock()
			if ctx.Err() == nil && errors.Is(err, googlesync.ErrKeychainDenied) {
				runtime.EventsEmit(ctx, "google-account-status")
			} else if err == nil && status.Enabled && ctx.Err() == nil {
				runtime.EventsEmit(ctx, "google-decision-sync", status)
			}
			if ctx.Err() == nil {
				a.runGoogleFolders(ctx)
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

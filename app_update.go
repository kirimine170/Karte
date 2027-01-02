package main

import (
	"errors"
	"path/filepath"
	"sync"
	"time"

	"karte/internal/desktopupdate"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

type updateState struct {
	mu          sync.Mutex
	client      desktopupdate.Client
	offer       desktopupdate.Release
	downloading bool
	savedPath   string
	savedFor    string
}

type UpdateCheck struct {
	Status       string `json:"status"`
	Version      string `json:"version,omitempty"`
	PublishedAt  string `json:"publishedAt,omitempty"`
	Downloadable bool   `json:"downloadable"`
	Notify       bool   `json:"notify"`
	SavedName    string `json:"savedName,omitempty"`
}

type UpdateProgress struct {
	Version string `json:"version"`
	Bytes   int64  `json:"bytes"`
	Total   int64  `json:"total"`
}

// CheckForUpdate は画面の起動時と，自動確認の時刻，利用者が確認を選んだときに呼ばれる．
func (a *App) CheckForUpdate(manual bool) UpdateCheck {
	a.updates.mu.Lock()
	defer a.updates.mu.Unlock()

	settings, err := desktopupdate.ReadSettings()
	if err != nil {
		a.writeOperationalLog("WARN", "update_settings_read")
		settings = desktopupdate.Settings{}
	}
	if !manual && (settings.AutoCheckDisabled || err != nil) {
		return UpdateCheck{Status: "skipped"}
	}
	now := time.Now()
	if !manual && !settings.Due(now) {
		cached := a.updates.offer
		if cached.Version == "" && settings.LastOffer != nil {
			cached = *settings.LastOffer
		}
		if cached.Version != "" && cached.Validate() == nil && desktopupdate.Newer(cached.Version, a.GetAppVersion().Version) {
			a.updates.offer = cached
			return a.availableUpdate(cached, settings)
		}
		a.updates.offer = desktopupdate.Release{}
		return UpdateCheck{Status: "skipped"}
	}
	settings.LastCheck = now
	if a.updates.offer.Version != "" {
		cached := a.updates.offer
		settings.LastOffer = &cached
	}
	a.saveUpdateSettings(settings)
	release, err := a.updates.client.Check(a.appContext())
	if errors.Is(err, desktopupdate.ErrUnpublished) {
		a.clearUpdateOffer(settings)
		return UpdateCheck{Status: "unpublished"}
	}
	if err != nil {
		a.writeOperationalLog("WARN", "update_check")
		return UpdateCheck{Status: "failed"}
	}
	app := a.GetAppVersion()
	if !desktopupdate.Newer(release.Version, app.Version) {
		a.clearUpdateOffer(settings)
		return UpdateCheck{Status: "current"}
	}
	a.updates.offer = release
	settings.LastOffer = &release
	a.saveUpdateSettings(settings)
	return a.availableUpdate(release, settings)
}

func (a *App) availableUpdate(release desktopupdate.Release, settings desktopupdate.Settings) UpdateCheck {
	app := a.GetAppVersion()
	_, downloadable := release.Assets[app.OS+"-"+app.Arch]
	result := UpdateCheck{
		Status:       "available",
		Version:      release.Version,
		PublishedAt:  release.PublishedAt.Format(time.RFC3339),
		Downloadable: downloadable,
		Notify:       settings.Notify(release.Version),
	}
	if a.updates.savedFor == release.Version {
		result.SavedName = filepath.Base(a.updates.savedPath)
	}
	return result
}

func (a *App) clearUpdateOffer(settings desktopupdate.Settings) {
	a.updates.offer = desktopupdate.Release{}
	if settings.LastOffer != nil {
		settings.LastOffer = nil
		a.saveUpdateSettings(settings)
	}
}

func (a *App) saveUpdateSettings(settings desktopupdate.Settings) {
	if err := settings.Save(); err != nil {
		a.writeOperationalLog("WARN", "update_settings_save")
	}
}

func (a *App) GetAutoUpdateCheck() (bool, error) {
	settings, err := desktopupdate.ReadSettings()
	if err != nil {
		return false, errors.New("自動確認の設定を読み込めませんでした．")
	}
	return !settings.AutoCheckDisabled, nil
}

func (a *App) SetAutoUpdateCheck(enabled bool) error {
	a.updates.mu.Lock()
	defer a.updates.mu.Unlock()
	settings, err := desktopupdate.ReadSettings()
	if err != nil {
		return errors.New("自動確認の設定を読み込めませんでした．")
	}
	settings.AutoCheckDisabled = !enabled
	if err := settings.Save(); err != nil {
		return errors.New("自動確認の設定を保存できませんでした．")
	}
	return nil
}

func (a *App) DismissUpdate(version string) error {
	a.updates.mu.Lock()
	defer a.updates.mu.Unlock()
	if version == "" || a.updates.offer.Version != version {
		return errors.New("アップデートをもう一度確認してください．")
	}
	settings, err := desktopupdate.ReadSettings()
	if err != nil {
		return errors.New("通知の設定を読み込めませんでした．")
	}
	settings.Dismissed = version
	if err := settings.Save(); err != nil {
		return errors.New("通知の設定を保存できませんでした．")
	}
	return nil
}

func (a *App) DownloadUpdate(version string) (string, error) {
	state := &a.updates
	state.mu.Lock()
	app := a.GetAppVersion()
	asset, available := state.offer.Assets[app.OS+"-"+app.Arch]
	switch {
	case state.downloading:
		state.mu.Unlock()
		return "", errors.New("アップデートをダウンロードしています．")
	case !available || state.offer.Version != version:
		state.mu.Unlock()
		return "", errors.New("この端末に合う配布ファイルが見つかりません．")
	}
	state.downloading = true
	state.mu.Unlock()
	defer func() {
		state.mu.Lock()
		state.downloading = false
		state.mu.Unlock()
	}()

	parent, err := desktopupdate.DownloadDir()
	if err != nil {
		return "", errors.New("保存先のフォルダを開けませんでした．")
	}
	ctx := a.appContext()
	hasRuntime := a.ctx != nil
	var last time.Time
	path, err := state.client.Download(ctx, asset, parent, func(bytes int64) {
		if !hasRuntime || (bytes < asset.Size && time.Since(last) < 120*time.Millisecond) {
			return
		}
		last = time.Now()
		runtime.EventsEmit(ctx, "update-progress", UpdateProgress{version, bytes, asset.Size})
	})
	if err != nil {
		return "", err
	}
	state.mu.Lock()
	state.savedPath, state.savedFor = path, version
	state.mu.Unlock()
	return filepath.Base(path), nil
}

func (a *App) OpenUpdateFolder(version string) error {
	a.updates.mu.Lock()
	path, savedFor := a.updates.savedPath, a.updates.savedFor
	a.updates.mu.Unlock()
	if path == "" || savedFor != version || openFolder(filepath.Dir(path)) != nil {
		return errors.New("保存場所を開けませんでした．")
	}
	return nil
}

func (a *App) OpenUpdateNotes(version string) error {
	a.updates.mu.Lock()
	notes, offered := a.updates.offer.NotesURL, a.updates.offer.Version
	a.updates.mu.Unlock()
	if offered != version || !desktopupdate.AllowedURL(notes) || a.ctx == nil {
		return errors.New("リリースノートを開けませんでした．")
	}
	runtime.BrowserOpenURL(a.ctx, notes)
	return nil
}

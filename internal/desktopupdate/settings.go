package desktopupdate

import (
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

type Settings struct {
	LastCheck time.Time `json:"last_check"`
	Dismissed string    `json:"dismissed,omitempty"`
	LastOffer *Release  `json:"last_offer,omitempty"`
	// 既存の設定でも自動確認を既定で有効にする．
	AutoCheckDisabled bool `json:"auto_check_disabled,omitempty"`
}

func (s Settings) Due(now time.Time) bool {
	return s.LastCheck.After(now) || now.Sub(s.LastCheck) >= 24*time.Hour
}

func (s Settings) Notify(version string) bool {
	return s.Dismissed == "" || Newer(version, s.Dismissed)
}

func configDir() (string, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "Karte"), nil
}

func ReadSettings() (Settings, error) {
	dir, err := configDir()
	if err != nil {
		return Settings{}, err
	}
	data, err := os.ReadFile(filepath.Join(dir, "update.json"))
	if errors.Is(err, os.ErrNotExist) {
		return Settings{}, nil
	}
	if err != nil {
		return Settings{}, err
	}
	var settings Settings
	err = json.Unmarshal(data, &settings)
	return settings, err
}

func (s Settings) Save() error {
	dir, err := configDir()
	if err != nil {
		return err
	}
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	file, err := os.CreateTemp(dir, ".update-*")
	if err != nil {
		return err
	}
	defer os.Remove(file.Name())
	defer file.Close()
	if err := json.NewEncoder(file).Encode(s); err != nil {
		return err
	}
	if err := file.Close(); err != nil {
		return err
	}
	return os.Rename(file.Name(), filepath.Join(dir, "update.json"))
}

func DownloadDir() (string, error) {
	if dir := userDownloads(); filepath.IsAbs(dir) {
		if info, err := os.Stat(dir); err == nil && info.IsDir() {
			return dir, nil
		}
	}
	dir, err := configDir()
	if err != nil {
		return "", err
	}
	dir = filepath.Join(dir, "updates")
	return dir, os.MkdirAll(dir, 0o700)
}

package googledrive

import (
	"encoding/json"
	"errors"
	"os"
	"runtime"
	"strings"

	"karte/internal/googlesync"
)

type credentialStore interface {
	Load() ([]byte, error)
	Save([]byte) error
	Remove() error
}

type savedSession struct {
	ClientID     string
	RefreshToken string
	Account      Account
}

func RememberSession() bool {
	return os.Getenv("KARTE_GOOGLE_DRIVE_REMEMBER") == "1" && (runtime.GOOS == "windows" || runtime.GOOS == "darwin")
}

func (s *Service) restoreSession(raw []byte, client credentials) {
	var saved savedSession
	if json.Unmarshal(raw, &saved) != nil || saved.ClientID != client.ClientID ||
		saved.RefreshToken == "" || saved.Account.Email == "" ||
		(s.expectedAccount != "" && !strings.EqualFold(s.expectedAccount, saved.Account.Email)) {
		return
	}
	s.client, s.account = client, saved.Account
	s.token.RefreshToken = saved.RefreshToken
}

func (s *Service) saveSession(client credentials, next token, account Account) error {
	if !s.remember {
		return nil
	}
	if next.RefreshToken == "" {
		return errors.New("Googleの更新トークンを取得できません。もう一度接続してください")
	}
	raw, err := json.Marshal(savedSession{client.ClientID, next.RefreshToken, account})
	if err != nil {
		return err
	}
	if err := s.store.Save(raw); err != nil {
		return errors.New("Google Driveの接続をOSに保存できません")
	}
	return nil
}

func (s *Service) forgetSession() error {
	s.clearSession()
	if s.store != nil && s.store.Remove() != nil {
		return errors.New("OSに保存したGoogle Driveの接続を削除できません")
	}
	return nil
}

func (s *Service) configureSession() {
	switch runtime.GOOS {
	case "windows", "darwin":
		key := "Karte.GoogleDriveFolder"
		if s.scope == readScope {
			key += ".Read"
		}
		s.store = googlesync.NewCredentialStore(key)
		s.remember = RememberSession()
		if s.remember {
			client, err := loadCredentials()
			if err == nil {
				if raw, err := s.store.Load(); err == nil {
					s.restoreSession(raw, client)
				}
			}
		}
	}
}

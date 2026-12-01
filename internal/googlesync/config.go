package googlesync

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"os"
	"strings"
)

// Desktop builds can set these values with the Go linker's -X flag.
var defaultClientID, defaultClientSecret string

var ErrClientSetup = errors.New("Googleでログインするには，先にクライアントIDとシークレットを設定してください．")
var errOSCredentialUnavailable = errors.New("OS credential storage is unavailable")

func (c Config) ready() bool {
	return c.ClientID != "" && c.ClientSecret != ""
}

func NewDesktopSession() *Session {
	return newDesktopSession(osCredentialStore{key: "Karte.GoogleOAuthClient"})
}

func newDesktopSession(store credentialStore) *Session {
	s := NewSession(Config{})
	s.clientStore = store
	raw, err := store.load()
	s.clientStorage = !errors.Is(err, errOSCredentialUnavailable)
	var saved Config
	if err == nil && json.Unmarshal(raw, &saved) != nil {
		saved = Config{}
	}
	s.clientSaved = saved.ready()
	s.config = desktopConfig(saved)
	return s
}

func desktopConfig(saved Config) Config {
	return Config{
		ClientID:     firstValue(os.Getenv("KARTE_GOOGLE_CLIENT_ID"), saved.ClientID, buildValue(defaultClientID)),
		ClientSecret: firstValue(os.Getenv("KARTE_GOOGLE_CLIENT_SECRET"), saved.ClientSecret, buildValue(defaultClientSecret)),
	}
}

func firstValue(values ...string) string {
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			return value
		}
	}
	return ""
}

func buildValue(value string) string {
	// buildmatrix encodes values so Wails and Go can split flags on spaces safely.
	const prefix = "base64:"
	if encoded, ok := strings.CutPrefix(value, prefix); ok {
		raw, err := base64.RawURLEncoding.DecodeString(encoded)
		if err != nil {
			return ""
		}
		return string(raw)
	}
	return value
}

func (s *Session) SaveClientConfig(config Config) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	config = Config{ClientID: strings.TrimSpace(config.ClientID), ClientSecret: strings.TrimSpace(config.ClientSecret)}
	if !config.ready() {
		return ErrClientSetup
	}
	raw, err := json.Marshal(config)
	if err != nil {
		return errors.New("Googleログインの設定を読み取れませんでした．")
	}
	if s.clientStore == nil {
		return errors.New("この環境ではGoogleログインの設定を保存できません．")
	}
	if err := s.clientStore.save(raw); err != nil {
		if errors.Is(err, errOSCredentialUnavailable) {
			return errors.New("このOSではGoogleログインの設定を安全に保存できません．")
		}
		return errors.New("Googleログインの設定をOSの保管場所に保存できませんでした．")
	}
	s.clientSaved = true
	s.config = desktopConfig(config)
	return nil
}

func (s *Session) ClearClientConfig() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.clientStore == nil {
		return errors.New("この環境ではGoogleログインの設定を削除できません．")
	}
	if err := s.clientStore.remove(); err != nil && !errors.Is(err, errMissingCredential) {
		if errors.Is(err, errOSCredentialUnavailable) {
			return errors.New("このOSではGoogleログインの設定を安全に削除できません．")
		}
		return errors.New("Googleログインの設定をOSの保管場所から削除できませんでした．")
	}
	s.clientSaved = false
	s.config = desktopConfig(Config{})
	return nil
}

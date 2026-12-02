package googlesync

import (
	"context"
	"errors"
	"testing"
)

func TestDesktopClientConfig(t *testing.T) {
	id, secret := defaultClientID, defaultClientSecret
	t.Cleanup(func() { defaultClientID, defaultClientSecret = id, secret })
	defaultClientID, defaultClientSecret = "base64:YnVpbHQtaWQ", "built-secret"
	t.Setenv("KARTE_GOOGLE_CLIENT_ID", " ")
	t.Setenv("KARTE_GOOGLE_CLIENT_SECRET", "")

	vault := &testCredentials{}
	s := newDesktopSession(vault)
	if want := (Config{"built-id", "built-secret"}); s.config != want {
		t.Fatalf("build defaults: got %v, want %v", s.config, want)
	}
	t.Setenv("KARTE_GOOGLE_CLIENT_ID", " env-id ")
	if got := newDesktopSession(vault).config; got != (Config{"env-id", "built-secret"}) {
		t.Fatalf("environment override: got %v", got)
	}
	if err := s.SaveClientConfig(Config{" saved-id ", " saved-secret "}); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveClientConfig(Config{"saved-id", "saved-secret"}); err != nil || vault.saves != 1 {
		t.Fatalf("unchanged settings: %d saves, %v", vault.saves, err)
	}
	want := Config{"env-id", "saved-secret"}
	if s.config != want {
		t.Fatalf("config after save: got %v, want %v", s.config, want)
	}
	if got := loadSavedConfig(t, vault, Config{"env-id", "built-secret"}); got != want {
		t.Fatalf("config after reopen: got %v, want %v", got, want)
	}
	t.Setenv("KARTE_GOOGLE_CLIENT_ID", "")
	if got := loadSavedConfig(t, vault, Config{"built-id", "built-secret"}); got != (Config{"saved-id", "saved-secret"}) {
		t.Fatalf("saved values: got %v", got)
	}
}

func TestDesktopSignInNeedsClientConfig(t *testing.T) {
	id, secret := defaultClientID, defaultClientSecret
	t.Cleanup(func() { defaultClientID, defaultClientSecret = id, secret })
	defaultClientID, defaultClientSecret = "", ""
	t.Setenv("KARTE_GOOGLE_CLIENT_ID", "synthetic-id")
	t.Setenv("KARTE_GOOGLE_CLIENT_SECRET", "")
	vault := &testCredentials{}
	s := newDesktopSession(vault)
	s.store = &testCredentials{}

	status, err := s.Status()
	if err != nil || status.Configured || !status.ClientStorage {
		t.Fatalf("status should offer setup: %+v, %v", status, err)
	}
	if _, err := s.SignIn(context.Background(), func(string) { t.Fatal("setup should be required before opening the browser") }); !errors.Is(err, ErrClientSetup) {
		t.Fatalf("sign-in error: %v", err)
	}
	if err := s.SaveClientConfig(Config{"saved-id", " "}); !errors.Is(err, ErrClientSetup) || vault.data != nil {
		t.Fatalf("incomplete config was accepted: %v", err)
	}
	if err := s.SaveClientConfig(Config{"saved-id", "saved-secret"}); err != nil {
		t.Fatal(err)
	}
	status, err = s.Status()
	if err != nil || !status.Configured || !status.ClientSaved {
		t.Fatalf("status should allow sign-in after saving: %+v, %v", status, err)
	}
}

func TestClearSavedClientConfig(t *testing.T) {
	id, secret := defaultClientID, defaultClientSecret
	t.Cleanup(func() { defaultClientID, defaultClientSecret = id, secret })
	defaultClientID, defaultClientSecret = "built-id", "built-secret"
	t.Setenv("KARTE_GOOGLE_CLIENT_ID", "")
	t.Setenv("KARTE_GOOGLE_CLIENT_SECRET", "")
	vault := &testCredentials{}
	s := newDesktopSession(vault)
	if err := s.SaveClientConfig(Config{"wrong-id", "wrong-secret"}); err != nil {
		t.Fatal(err)
	}
	if s.config != (Config{"wrong-id", "wrong-secret"}) {
		t.Fatalf("saved typo: %v", s.config)
	}
	if err := s.ClearClientConfig(); err != nil {
		t.Fatal(err)
	}
	if s.clientSaved || s.config != (Config{"built-id", "built-secret"}) {
		t.Fatalf("cleared config: saved=%v config=%v", s.clientSaved, s.config)
	}
	if vault.data != nil {
		t.Fatal("cleared store still has data")
	}
}

func loadSavedConfig(t *testing.T, vault *testCredentials, initial Config) Config {
	t.Helper()
	loads := vault.loads
	s := newDesktopSession(vault)
	s.store = &testCredentials{}
	if s.config != initial || vault.loads != loads {
		t.Fatal("desktop session read saved settings at construction")
	}
	if status, _ := s.Status(); !status.Configured || status.ClientSaved || vault.loads != loads {
		t.Fatalf("status read saved settings with defaults available: %+v", status)
	}
	for range 2 {
		if status, _ := s.ClientConfigStatus(); !status.ClientSaved || vault.loads != loads+1 {
			t.Fatalf("saved settings should be loaded once: %+v, loads=%d", status, vault.loads-loads)
		}
	}
	return s.config
}

func TestRetryReadsOneItemWithSavedClient(t *testing.T) {
	id, secret := defaultClientID, defaultClientSecret
	t.Cleanup(func() { defaultClientID, defaultClientSecret = id, secret })
	defaultClientID, defaultClientSecret = "built-id", "built-secret"
	t.Setenv("KARTE_GOOGLE_CLIENT_ID", "")
	t.Setenv("KARTE_GOOGLE_CLIENT_SECRET", "")
	client := &testCredentials{data: []byte(`{"ClientID":"custom-id","ClientSecret":"synthetic-secret"}`)}
	token := &testCredentials{
		data:    []byte(`{"access_token":"access","refresh_token":"refresh","client_id":"custom-id","subject":"subject"}`),
		loadErr: ErrKeychainDenied,
	}
	s := newDesktopSession(client)
	s.store = token
	if status, _ := s.Status(); !status.KeychainDenied || token.loads != 1 || client.loads != 0 {
		t.Fatalf("initial denial: %+v, token loads=%d, client loads=%d", status, token.loads, client.loads)
	}
	token.loadErr = nil
	if status, _ := s.RetryKeychain(); !status.ClientConfigPending || status.KeychainDenied || token.loads != 2 || client.loads != 0 {
		t.Fatalf("token retry: %+v, token loads=%d, client loads=%d", status, token.loads, client.loads)
	}
	if status, _ := s.Status(); !status.ClientConfigPending || client.loads != 0 {
		t.Fatalf("background status: %+v, client loads=%d", status, client.loads)
	}
	client.loadErr = ErrKeychainDenied
	if status, _ := s.RetryKeychain(); !status.KeychainDenied || token.loads != 2 || client.loads != 1 {
		t.Fatalf("client denial: %+v, token loads=%d, client loads=%d", status, token.loads, client.loads)
	}
	client.loadErr = nil
	if status, _ := s.RetryKeychain(); !status.Connected || status.KeychainDenied || token.loads != 2 || client.loads != 2 {
		t.Fatalf("client retry: %+v, token loads=%d, client loads=%d", status, token.loads, client.loads)
	}
}

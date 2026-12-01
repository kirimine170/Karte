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
	want := Config{"env-id", "saved-secret"}
	if s.config != want {
		t.Fatalf("config after save: got %v, want %v", s.config, want)
	}
	if got := newDesktopSession(vault).config; got != want {
		t.Fatalf("config after reopen: got %v, want %v", got, want)
	}
	t.Setenv("KARTE_GOOGLE_CLIENT_ID", "")
	if got := newDesktopSession(vault).config; got != (Config{"saved-id", "saved-secret"}) {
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

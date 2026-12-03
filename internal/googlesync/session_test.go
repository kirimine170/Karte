package googlesync

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"
)

type testCredentials struct {
	data                  []byte
	loadErr               error
	loads, saves, removes int
}

func (m *testCredentials) load() ([]byte, error) {
	m.loads++
	if m.loadErr != nil {
		return nil, m.loadErr
	}
	if m.data == nil {
		return nil, errMissingCredential
	}
	return m.data, nil
}
func (m *testCredentials) save(data []byte) error {
	m.saves++
	m.data = append([]byte(nil), data...)
	return nil
}
func (m *testCredentials) remove() error {
	m.removes++
	m.data = nil
	return nil
}

func TestDesktopOAuthAndCredentialLifecycle(t *testing.T) {
	config := Config{ClientID: "test-client", ClientSecret: "test-secret"}
	session := NewSession(config)
	vault := &testCredentials{}
	session.store = vault
	challenge := make(chan string, 1)
	mux := http.NewServeMux()
	mux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) {
		if r.ParseForm() != nil || r.Form.Get("client_id") != config.ClientID ||
			r.Form.Get("client_secret") != config.ClientSecret {
			t.Error("invalid OAuth client form")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if r.Form.Get("grant_type") == "authorization_code" {
			digest := sha256.Sum256([]byte(r.Form.Get("code_verifier")))
			if r.Form.Get("code") != "test-code" || base64.RawURLEncoding.EncodeToString(digest[:]) != <-challenge {
				t.Error("OAuth exchange did not bind the verifier")
			}
			_, _ = fmt.Fprint(w, `{"access_token":"test-access","refresh_token":"test-refresh","expires_in":3600}`)
			return
		}
		if r.Form.Get("refresh_token") != "test-refresh" {
			t.Error("refresh did not use the saved credential")
		}
		_, _ = fmt.Fprint(w, `{"access_token":"test-fresh","expires_in":3600}`)
	})
	mux.HandleFunc("GET /profile", func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-access" {
			t.Error("profile request did not authenticate")
		}
		_, _ = fmt.Fprint(w, `{"sub":"test-subject","email":"user@example.invalid"}`)
	})
	server := httptest.NewServer(mux)
	defer server.Close()
	session.tokenEndpoint, session.profileEndpoint = server.URL+"/token", server.URL+"/profile"

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	status, err := session.SignIn(ctx, func(auth string) {
		u, err := url.Parse(auth)
		if err != nil {
			t.Fatal(err)
		}
		query := u.Query()
		if query.Get("code_challenge_method") != "S256" || query.Get("access_type") != "offline" ||
			!strings.Contains(query.Get("scope"), driveScope) || query.Get("client_secret") != "" {
			t.Fatal("invalid browser authorization parameters")
		}
		challenge <- query.Get("code_challenge")
		redirect := query.Get("redirect_uri")
		for _, state := range []string{"wrong", query.Get("state")} {
			callback := redirect + "?" + url.Values{"state": {state}, "code": {"test-code"}}.Encode()
			response, err := http.Get(callback)
			if err != nil {
				t.Fatal(err)
			}
			response.Body.Close()
			if (state == "wrong") != (response.StatusCode == http.StatusBadRequest) {
				t.Fatal("callback did not enforce state")
			}
		}
	})
	if err != nil || !status.Connected || status.Email != "user@example.invalid" {
		t.Fatalf("OAuth sign-in failed: %v", err)
	}
	public, err := json.Marshal(status)
	if err != nil || strings.Contains(string(public), "test-access") || strings.Contains(string(public), "test-refresh") {
		t.Fatal("public status exposed a credential")
	}

	value, err := session.read()
	if err != nil {
		t.Fatal(err)
	}
	value.ExpiresAt = time.Now().Add(-time.Hour)
	if err := session.save(value); err != nil {
		t.Fatal(err)
	}
	restarted := NewSession(config)
	restarted.store, restarted.tokenEndpoint = vault, session.tokenEndpoint
	fresh, err := restarted.authorization(ctx)
	if err != nil || fresh.AccessToken != "test-fresh" || fresh.RefreshToken != "test-refresh" {
		t.Fatalf("credential did not refresh after restart: %v", err)
	}
	if err := restarted.SignOut(); err != nil {
		t.Fatal(err)
	}
	if _, err := restarted.authorization(ctx); !errors.Is(err, ErrSignedOut) {
		t.Fatal("credential remained after logout")
	}
}

func TestCredentialCache(t *testing.T) {
	config := Config{"synthetic-id", "synthetic-secret"}
	value := credential{
		AccessToken: "access", RefreshToken: "refresh", ClientID: config.ClientID,
		Subject: "subject", ExpiresAt: time.Now().Add(time.Hour).UTC(),
	}
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal(err)
	}
	vault := &testCredentials{data: raw}
	s := NewSession(config)
	s.store = vault

	start := make(chan struct{})
	var requests sync.WaitGroup
	requests.Add(2)
	go func() {
		defer requests.Done()
		<-start
		if status, err := s.Status(); err != nil || !status.Connected {
			t.Errorf("status: %+v, %v", status, err)
		}
	}()
	go func() {
		defer requests.Done()
		<-start
		if got, err := s.authorization(context.Background()); err != nil || got.AccessToken != value.AccessToken {
			t.Errorf("authorization failed: %v", err)
		}
	}()
	close(start)
	requests.Wait()

	if err := s.save(value); err != nil {
		t.Fatal(err)
	}
	if vault.loads != 1 || vault.saves != 0 {
		t.Fatalf("unchanged token: %d loads, %d saves", vault.loads, vault.saves)
	}
	value.AccessToken = "updated"
	if err := s.save(value); err != nil {
		t.Fatal(err)
	}
	if got, err := s.authorization(context.Background()); err != nil || got.AccessToken != value.AccessToken {
		t.Fatalf("updated authorization: %v", err)
	}
	if vault.loads != 1 || vault.saves != 1 {
		t.Fatalf("updated token: %d loads, %d saves", vault.loads, vault.saves)
	}
}

func TestSaveWithoutPriorLoadDoesNotRead(t *testing.T) {
	config := Config{"synthetic-id", "synthetic-secret"}
	value := credential{
		AccessToken: "access", RefreshToken: "refresh", ClientID: config.ClientID,
		Subject: "subject", ExpiresAt: time.Now().Add(time.Hour).UTC(),
	}
	vault := &testCredentials{}
	s := NewSession(config)
	s.store = vault
	if err := s.save(value); err != nil {
		t.Fatal(err)
	}
	if vault.loads != 0 || vault.saves != 1 {
		t.Fatalf("first save: %d loads, %d saves", vault.loads, vault.saves)
	}
	if err := s.save(value); err != nil {
		t.Fatal(err)
	}
	if vault.loads != 0 || vault.saves != 1 {
		t.Fatalf("unchanged save: %d loads, %d saves", vault.loads, vault.saves)
	}
}

func TestKeychainDenial(t *testing.T) {
	config := Config{"synthetic-id", "synthetic-secret"}
	raw, err := json.Marshal(credential{
		AccessToken: "access", RefreshToken: "refresh", ClientID: config.ClientID, Subject: "subject",
	})
	if err != nil {
		t.Fatal(err)
	}
	vault := &testCredentials{data: raw, loadErr: fmt.Errorf("denied: %w", ErrKeychainDenied)}
	s := NewSession(config)
	s.store = vault

	for range 2 {
		if status, err := s.Status(); err != nil || status.Connected || !status.KeychainDenied || status.AccountError == "" {
			t.Fatalf("denied status: %+v, %v", status, err)
		}
	}
	if _, err := s.authorization(context.Background()); !errors.Is(err, ErrKeychainDenied) {
		t.Fatalf("authorization: %v", err)
	}
	if err := s.SignOut(); !errors.Is(err, ErrKeychainDenied) {
		t.Fatalf("sign-out while denied: %v", err)
	}
	if vault.loads != 1 || vault.removes != 0 {
		t.Fatalf("denial: %d loads, %d removes", vault.loads, vault.removes)
	}
	if status, _ := s.RetryKeychain(); !status.KeychainDenied || vault.loads != 2 {
		t.Fatalf("denied again: %+v, %d loads", status, vault.loads)
	}
	vault.loadErr = nil
	if status, _ := s.RetryKeychain(); !status.Connected || status.KeychainDenied || vault.loads != 3 || vault.removes != 0 {
		t.Fatalf("retry: %+v, %d loads, %d removes", status, vault.loads, vault.removes)
	}
	if status, _ := s.RetryKeychain(); !status.Connected || vault.loads != 3 {
		t.Fatalf("retry after success: %+v, %d loads", status, vault.loads)
	}
}

func TestIncrementalFolderAccess(t *testing.T) {
	for _, tc := range []struct {
		name, scope, subject string
		wantAccess           bool
	}{
		{"granted", driveScope + " " + folderScope, "original", true},
		{"personal only", driveScope, "original", false},
		{"scope omitted", "", "original", false},
		{"wrong account", driveScope + " " + folderScope, "other", false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			session := NewSession(Config{ClientID: "client", ClientSecret: "secret"})
			session.store = &testCredentials{}
			old := credential{
				ClientID: "client", Subject: "original", AccessToken: "personal", RefreshToken: "initial",
				Scope: driveScope, ExpiresAt: time.Now().Add(time.Hour),
			}
			if err := session.save(old); err != nil {
				t.Fatal(err)
			}
			mux := http.NewServeMux()
			mux.HandleFunc("POST /token", func(w http.ResponseWriter, r *http.Request) {
				if err := r.ParseForm(); err != nil {
					t.Error(err)
				}
				if r.Form.Get("grant_type") == "refresh_token" {
					if r.Form.Get("refresh_token") != "combined" {
						t.Error("did not refresh the combined grant")
					}
					fmt.Fprint(w, `{"access_token":"refreshed","expires_in":3600}`)
					return
				}
				_ = json.NewEncoder(w).Encode(map[string]any{
					"scope": tc.scope, "expires_in": 3600, "access_token": "new", "refresh_token": "combined",
				})
			})
			mux.HandleFunc("GET /profile", func(w http.ResponseWriter, r *http.Request) {
				_ = json.NewEncoder(w).Encode(map[string]string{"sub": tc.subject})
			})
			server := httptest.NewServer(mux)
			defer server.Close()
			session.tokenEndpoint, session.profileEndpoint = server.URL+"/token", server.URL+"/profile"
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			if _, _, err := session.FolderAccess(ctx); !errors.Is(err, ErrFolderScope) {
				t.Fatalf("personal scope enabled folder access: %v", err)
			}
			err := session.GrantFolderAccess(ctx, func(auth string) {
				u, err := url.Parse(auth)
				if err != nil {
					t.Fatal(err)
				}
				query := u.Query()
				if query.Get("include_granted_scopes") != "true" ||
					!hasScope(query.Get("scope"), folderScope) || !hasScope(query.Get("scope"), driveScope) {
					t.Fatalf("wrong incremental authorization parameters: %v", query)
				}
				callback := query.Get("redirect_uri") + "?" + url.Values{"code": {"test"}, "state": {query.Get("state")}}.Encode()
				res, err := http.Get(callback)
				if err != nil {
					t.Fatal(err)
				}
				res.Body.Close()
			})
			if (err == nil) != tc.wantAccess {
				t.Fatalf("incremental authorization: %v", err)
			}
			value, err := session.read()
			if err != nil || value.Subject != old.Subject || !hasScope(value.Scope, driveScope) {
				t.Fatalf("personal login was lost: %v", err)
			}
			if tc.wantAccess {
				value.ExpiresAt = time.Now()
				if err := session.save(value); err != nil {
					t.Fatal(err)
				}
			} else if value.AccessToken != old.AccessToken {
				t.Fatal("failed consent replaced the personal token")
			}
			drive, account, err := session.FolderAccess(ctx)
			if tc.wantAccess {
				if err != nil || drive == nil || account != accountHash(old) {
					t.Fatalf("combined grant did not survive refresh: %v", err)
				}
			} else if !errors.Is(err, ErrFolderScope) || drive != nil {
				t.Fatalf("folder access enabled without consent: %v", err)
			}
		})
	}
}

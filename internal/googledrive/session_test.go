package googledrive

import (
	"bytes"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

type memoryCredential struct{ data []byte }

func (s *memoryCredential) Load() ([]byte, error) { return s.data, nil }
func (s *memoryCredential) Save(data []byte) error {
	s.data = data
	return nil
}
func (s *memoryCredential) Remove() error { s.data = nil; return nil }

func TestRememberedSessionRefreshesAndDisconnectRemovesIt(t *testing.T) {
	store := &memoryCredential{}
	client := credentials{ClientID: "example.apps.googleusercontent.com"}
	account := Account{Email: "drive@example.invalid", PermissionID: "example"}
	original := newService(scope)
	original.store = store
	initial := token{AccessToken: "memory-only", RefreshToken: "first-refresh"}
	if err := original.saveSession(client, initial, account); err != nil || len(store.data) != 0 {
		t.Fatalf("default session wrote credentials: %v", err)
	}
	original.remember = true
	if err := original.saveSession(client, initial, account); err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(store.data, []byte(initial.AccessToken)) {
		t.Fatal("saved access token")
	}
	resumed := newService(scope)
	resumed.store, resumed.remember = store, true
	resumed.restoreSession(store.data, credentials{ClientID: "other"})
	if resumed.Account().Email != "" {
		t.Fatal("restored credentials for a different client")
	}
	resumed.restoreSession(store.data, client)
	if !resumed.Account().SameUser(account) {
		t.Fatal("account was not restored")
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("grant_type") != "refresh_token" || r.FormValue("refresh_token") != initial.RefreshToken {
			t.Error("did not exchange the saved refresh token")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		fmt.Fprint(w, `{"access_token":"next-access","refresh_token":"next-refresh","token_type":"Bearer","expires_in":3600}`)
	}))
	defer server.Close()
	resumed.tokenURL = server.URL
	if access, err := resumed.accessToken(t.Context()); err != nil || access != "next-access" {
		t.Fatalf("saved credentials could not refresh: %v", err)
	}
	if !bytes.Contains(store.data, []byte("next-refresh")) {
		t.Fatal("rotated refresh token was not saved")
	}
	if err := resumed.Disconnect(); err != nil || len(store.data) != 0 || resumed.Account().Email != "" {
		t.Fatalf("disconnect did not clear the session: %v", err)
	}
}

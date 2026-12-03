package googlesync

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"karte/internal/canonical"
	"karte/internal/ephyoutbox"
	"karte/internal/inbox"
)

type inboxTestTransport func(*http.Request) (*http.Response, error)

func (transport inboxTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

func TestSyncWorkspaceInbox(t *testing.T) {
	const name = "fixture"
	hash := canonical.Hash([]byte(name))
	prefix := inboxStatePrefix + hash + "-"
	decisions := drivePrefix + hash + "-"
	files := map[string][]byte{}
	hidden := false
	failPrefix := ""
	requests := 0
	downloads := 0
	var listed []string
	client := &http.Client{Transport: inboxTestTransport(func(r *http.Request) (*http.Response, error) {
		requests++
		w := httptest.NewRecorder()
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/upload/drive/v3/files":
			_, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
			if err != nil {
				t.Fatal(err)
			}
			reader := multipart.NewReader(r.Body, params["boundary"])
			part, err := reader.NextPart()
			if err != nil {
				t.Fatal(err)
			}
			var metadata struct {
				Name    string
				Parents []string
			}
			if err := json.NewDecoder(part).Decode(&metadata); err != nil {
				t.Fatal(err)
			}
			part, err = reader.NextPart()
			if err != nil {
				t.Fatal(err)
			}
			raw, err := io.ReadAll(part)
			if err != nil {
				t.Fatal(err)
			}
			if metadata.Name != prefix+canonical.Hash(raw) || len(metadata.Parents) != 1 || metadata.Parents[0] != "appDataFolder" {
				t.Fatalf("wrong inbox file metadata: %+v", metadata)
			}
			var payload map[string]map[string]json.RawMessage
			if err := json.Unmarshal(raw, &payload); err != nil {
				t.Fatal(err)
			}
			for _, fields := range payload {
				if len(fields) != 4 || fields["read"] == nil || fields["read_at"] == nil ||
					fields["trashed"] == nil || fields["trashed_at"] == nil {
					t.Fatalf("unexpected fields: %s", raw)
				}
			}
			if _, exists := files[metadata.Name]; exists {
				t.Fatal("duplicate upload")
			}
			files[metadata.Name] = raw
			_, _ = io.WriteString(w, `{}`)
		case r.URL.Path == "/drive/v3/files":
			query := r.URL.Query().Get("q")
			listPrefix := strings.TrimSuffix(strings.TrimPrefix(query, "trashed = false and name contains '"), "'")
			if r.URL.Query().Get("spaces") != "appDataFolder" || (listPrefix != prefix && listPrefix != decisions) {
				t.Fatalf("unexpected list query: %s", r.URL.RawQuery)
			}
			listed = append(listed, listPrefix)
			if listPrefix == failPrefix {
				w.WriteHeader(http.StatusServiceUnavailable)
				break
			}
			var matches []driveFile
			if !hidden {
				for id := range files {
					if strings.HasPrefix(id, listPrefix) {
						matches = append(matches, driveFile{ID: id, Name: id})
					}
				}
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"files": matches})
		case r.Method == http.MethodDelete:
			id := strings.TrimPrefix(r.URL.Path, "/drive/v3/files/")
			if files[id] == nil {
				t.Fatalf("unexpected delete: %s", r.URL)
			}
			delete(files, id)
			w.WriteHeader(http.StatusNoContent)
		default:
			id := strings.TrimPrefix(r.URL.Path, "/drive/v3/files/")
			if files[id] == nil || r.URL.Query().Get("alt") != "media" {
				t.Fatalf("unexpected download: %s", r.URL)
			}
			downloads++
			_, _ = w.Write(files[id])
		}
		return w.Result(), nil
	})}
	newSession := func(subject string) *Session {
		s := NewSession(Config{ClientID: "test-client", ClientSecret: "test-secret"})
		s.client = client
		vault := &testCredentials{}
		if subject != "" {
			raw, err := json.Marshal(credential{ClientID: "test-client", Subject: subject,
				AccessToken: "access", RefreshToken: "refresh", ExpiresAt: time.Now().Add(time.Hour)})
			if err != nil {
				t.Fatal(err)
			}
			vault.data = raw
		}
		s.store = vault
		return s
	}
	session := newSession("test-account")
	device := func() inbox.Store {
		root := t.TempDir()
		if _, err := session.SetWorkspaceSync(root, name, true); err != nil {
			t.Fatal(err)
		}
		return inbox.Store{Root: root}
	}
	receive := func(store inbox.Store, candidate string) (id string, path string) {
		t.Helper()
		err := canonical.WithWriter(store.Root, func(w *canonical.Writer) error {
			var err error
			id, path, _, err = inbox.Receive(w, ephyoutbox.Proposal{
				CandidateID: candidate, CreatedAt: "2026-12-02T00:00:00Z",
				Sensitivity: "internal", ProposedBody: "synthetic message",
			}, inbox.Sender{ID: "test-sender"}, nil)
			return err
		})
		if err != nil {
			t.Fatal(err)
		}
		return
	}
	ctx := context.Background()
	sync := func(store inbox.Store) {
		t.Helper()
		status, err := session.SyncWorkspace(ctx, store.Root)
		if err != nil || status.LastSync == "" || status.Conflicts != 0 {
			t.Fatalf("unexpected decision sync result: %+v, %v", status, err)
		}
	}
	check := func(store inbox.Store, id string, read, trashed bool, event string) {
		t.Helper()
		item, err := store.Read(id)
		if err != nil {
			t.Fatal(err)
		}
		if item.State.Read != read || item.State.Trashed != trashed || item.Events[len(item.Events)-1].Type != event {
			t.Fatalf("unexpected item after sync: %+v, events %+v", item.State, item.Events)
		}
		raw, err := os.ReadFile(filepath.Join(store.Root, ".mdsys/inbox/state.json"))
		if err != nil {
			t.Fatal(err)
		}
		var states map[string]inbox.State
		if err := json.Unmarshal(raw, &states); err != nil || states[id] != item.State {
			t.Fatalf("state cache differs from history: %s (%v)", raw, err)
		}
	}
	a, b := device(), device()
	id, _ := receive(a, "shared")
	receive(b, "shared")
	other, path := receive(a, "only-on-a")
	for _, err := range []error{a.SetRead(id, true), a.SetRead(other, true)} {
		if err != nil {
			t.Fatal(err)
		}
	}
	sync(a)
	sync(b)
	check(b, id, true, false, "read")
	if _, err := os.Stat(filepath.Join(b.Root, path)); !os.IsNotExist(err) {
		t.Fatalf("sync created an inbox message: %v", err)
	}
	if _, err := os.Stat(filepath.Join(b.Root, ".mdsys/inbox/events", other+".jsonl")); !os.IsNotExist(err) {
		t.Fatalf("sync created an inbox history: %v", err)
	}

	if err := b.SetTrashed(id, true); err != nil {
		t.Fatal(err)
	}
	sync(b)
	sync(a)
	check(a, id, true, true, "trashed")

	// Model two uploads whose listings cannot yet see either new upload.
	hidden = true
	if err := a.SetRead(id, false); err != nil {
		t.Fatal(err)
	}
	sync(a)
	if err := b.SetTrashed(id, false); err != nil {
		t.Fatal(err)
	}
	sync(b)
	hidden = false
	sync(a)
	if len(files) != 1 {
		t.Fatalf("expected superseded snapshots to be removed, got %d", len(files))
	}
	check(a, id, false, false, "restored")
	sync(b)
	check(b, id, false, false, "unread")
	receive(b, "only-on-a")
	sync(b)
	check(b, other, true, false, "read")
	if len(files) != 1 {
		t.Fatal("sync uploaded an already available snapshot")
	}

	copied := device()
	dest := filepath.Join(copied.Root, filepath.Dir(path))
	if err := os.MkdirAll(dest, 0o755); err != nil {
		t.Fatal(err)
	}
	raw, err := os.ReadFile(filepath.Join(a.Root, path))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(copied.Root, path), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	beforeDownloads := downloads
	sync(copied)
	check(copied, other, true, false, "read")
	if downloads != beforeDownloads+1 {
		t.Fatalf("compacted sync downloaded %d snapshots", downloads-beforeDownloads)
	}

	listed = nil
	failPrefix = decisions
	if _, err := session.SyncWorkspace(ctx, a.Root); err == nil || len(listed) != 2 || listed[1] != prefix {
		t.Fatalf("inbox sync did not run after the decision error: %v, %v", err, listed)
	}
	failPrefix = prefix
	sync(a)

	before := requests
	for _, s := range []*Session{newSession(""), newSession("other-account")} {
		if _, err := s.SyncWorkspace(ctx, a.Root); err == nil {
			t.Fatal("unexpected successful sync without the linked account")
		}
	}
	if _, err := session.SetWorkspaceSync(a.Root, "", false); err != nil {
		t.Fatal(err)
	}
	if _, err := session.SyncWorkspace(ctx, a.Root); err != ErrSyncDisabled || requests != before {
		t.Fatalf("ineligible sync contacted Drive: %v, requests %d", err, requests-before)
	}
}

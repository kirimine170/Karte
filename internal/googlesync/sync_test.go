package googlesync

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
)

type memoryDrive struct {
	files   map[string]driveRevision
	data    map[string]revision
	offline bool
}

func (m *memoryDrive) list(context.Context) (map[string]driveRevision, error) {
	if m.offline {
		return nil, errors.New("offline")
	}
	out := make(map[string]driveRevision, len(m.files))
	for id, file := range m.files {
		out[id] = file
	}
	return out, nil
}

func (m *memoryDrive) read(_ context.Context, file driveRevision) (revision, error) {
	return m.data[file.ID], nil
}

func (m *memoryDrive) create(_ context.Context, id string, value revision, raw []byte) error {
	if id != canonical.Hash(raw) {
		return errors.New("revision hash mismatch")
	}
	m.files[id] = driveRevision{ID: id, Parent: value.Parent, FileID: id}
	m.data[id] = value
	return nil
}

func TestDecisionDriveOfflineAndConflicts(t *testing.T) {
	ctx := context.Background()
	first, second := t.TempDir(), t.TempDir()
	drive := &memoryDrive{files: map[string]driveRevision{}, data: map[string]revision{}}
	link := workspaceLink{
		SyncStatus: SyncStatus{Enabled: true, Name: "fixture"},
		Account:    strings.Repeat("a", 64),
	}
	for _, root := range []string{first, second} {
		if err := canonical.WithWriter(root, func(w *canonical.Writer) error { return saveLink(w, link) }); err != nil {
			t.Fatal(err)
		}
	}
	run := func(root string) (SyncStatus, error) {
		t.Helper()
		var current workspaceLink
		if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
			var err error
			current, err = readLink(w)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return syncWithStore(ctx, root, current, drive)
	}
	snapshot := func(root string) decisionlog.Snapshot {
		t.Helper()
		var value decisionlog.Snapshot
		if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
			var err error
			value, err = decisionlog.ReadSnapshot(w)
			return err
		}); err != nil {
			t.Fatal(err)
		}
		return value
	}

	var id string
	err := canonical.WithWriter(first, func(w *canonical.Writer) error {
		if err := decisionlog.InitializeSettings(w); err != nil {
			return err
		}
		records, err := (decisionlog.Settings{}).ExtractSummary("2026-11-12_fixture.txt",
			[]byte("【Karte】【決定】同期の検証。"), "https://example.invalid/source", time.Now())
		if err != nil || len(records) != 1 {
			t.Fatalf("extract decision: %v", err)
		}
		id = records[0].ID
		_, err = decisionlog.Accept(w, records[0])
		return err
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := run(first); err != nil {
		t.Fatal(err)
	}
	if _, err := run(second); err != nil {
		t.Fatal(err)
	}
	base := snapshot(second)
	if base.Records[id].ID != id || base.Settings == nil || len(base.Settings.PrivateTogether) != 1 {
		t.Fatal("sync did not restore the record and publication settings")
	}

	edit := func(root, content string) {
		t.Helper()
		if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
			before, err := decisionlog.ReadSnapshot(w)
			if err != nil {
				return err
			}
			after := decisionlog.Snapshot{Settings: before.Settings, Records: map[string]decisionlog.Record{}}
			record := before.Records[id]
			record.Content = content
			after.Records[id] = record
			return decisionlog.ApplySnapshot(w, before, after)
		}); err != nil {
			t.Fatal(err)
		}
	}
	drive.offline = true
	edit(second, "second offline edit")
	if _, err := run(second); err == nil || snapshot(second).Records[id].Content != "second offline edit" {
		t.Fatal("offline sync changed the local record")
	}
	drive.offline = false
	if _, err := run(second); err != nil {
		t.Fatal(err)
	}
	if _, err := run(first); err != nil || snapshot(first).Records[id].Content != "second offline edit" {
		t.Fatalf("reverse sync failed: %v", err)
	}

	edit(first, "first concurrent edit")
	edit(second, "second concurrent edit")
	if _, err := run(first); err != nil {
		t.Fatal(err)
	}
	if status, err := run(second); err != nil || status.Conflicts != 1 {
		t.Fatalf("sync missed the conflict: %+v %v", status, err)
	}
	if status, err := run(first); err != nil || status.Conflicts != 1 {
		t.Fatalf("origin did not receive the conflict: %+v %v", status, err)
	}
	for _, pair := range [][3]string{{first, "first concurrent edit", "second concurrent edit"}, {second, "second concurrent edit", "first concurrent edit"}} {
		if snapshot(pair[0]).Records[id].Content != pair[1] {
			t.Fatal("sync overwrote a concurrent edit")
		}
		path := filepath.Join(pair[0], syncDir, "conflicts")
		files, err := os.ReadDir(path)
		if err != nil || len(files) != 1 {
			t.Fatalf("expected one conflict copy: %v", err)
		}
		raw, err := os.ReadFile(filepath.Join(path, files[0].Name()))
		var copy revision
		if err != nil || json.Unmarshal(raw, &copy) != nil || copy.Snapshot.Records[id].Content != pair[2] {
			t.Fatal("other concurrent version was not retained")
		}
	}
}

func TestAutoEnableSync(t *testing.T) {
	records, err := (decisionlog.Settings{}).ExtractSummary("2026-11-12_fixture.txt",
		[]byte("【Karte】【決定】同期の検証。"), "https://example.invalid/source", time.Now())
	if err != nil || len(records) != 1 {
		t.Fatalf("extract decision: %v", err)
	}
	record := records[0]
	for _, tc := range []struct {
		label            string
		names            []string
		legacy           bool
		local, remote    bool
		settings         bool
		configured, stop bool
		state, name      string
	}{
		{label: "default name", local: true, state: "enabled", name: "main"},
		{label: "existing name", names: []string{"fixture"}, remote: true, state: "enabled", name: "fixture"},
		{label: "multiple targets", names: []string{"fixture", "other"}, state: "choose"},
		{label: "legacy target", names: []string{"fixture"}, legacy: true, state: "choose"},
		{label: "both have records", names: []string{"fixture"}, local: true, remote: true, state: "choose"},
		{label: "remote version without records", names: []string{"fixture"}, local: true, state: "choose"},
		{label: "local settings without records", names: []string{"fixture"}, settings: true, remote: true, state: "choose"},
		{label: "already enabled", configured: true, state: "configured", name: "saved"},
		{label: "stopped", configured: true, stop: true, state: "configured", name: "saved"},
	} {
		t.Run(tc.label, func(t *testing.T) {
			root := t.TempDir()
			session := NewSession(Config{ClientID: "test-client"})
			session.store = &testCredentials{}
			value := credential{AccessToken: "test-access", RefreshToken: "test-refresh",
				ClientID: "test-client", Subject: "test-subject", ExpiresAt: time.Now().Add(time.Hour)}
			if err := session.save(value); err != nil {
				t.Fatal(err)
			}
			if tc.configured {
				if _, err := session.SetWorkspaceSync(root, tc.name, true); err != nil {
					t.Fatal(err)
				}
				if tc.stop {
					if _, err := session.SetWorkspaceSync(root, tc.name, false); err != nil {
						t.Fatal(err)
					}
				}
			}
			if tc.local || tc.settings {
				if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
					if err := decisionlog.InitializeSettings(w); err != nil {
						return err
					}
					if !tc.local {
						return nil
					}
					_, err := decisionlog.Accept(w, record)
					return err
				}); err != nil {
					t.Fatal(err)
				}
			}
			item := revision{Snapshot: decisionlog.Snapshot{Records: map[string]decisionlog.Record{}}}
			if tc.remote {
				item.Snapshot.Records[record.ID] = record
			}
			body, err := json.Marshal(item)
			if err != nil {
				t.Fatal(err)
			}
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if tc.configured {
					t.Error("configured workspaces must not query Drive")
				}
				if r.URL.Query().Get("alt") == "media" {
					t.Error("auto setup must use the version list")
					w.WriteHeader(http.StatusBadRequest)
					return
				}
				var files []driveFile
				for _, name := range tc.names {
					fileName := drivePrefix + canonical.Hash([]byte(name)) + "-" + canonical.Hash(body)
					if !strings.Contains(r.URL.Query().Get("q"), "'"+drivePrefix+"'") &&
						!strings.Contains(r.URL.Query().Get("q"), fileName[:len(fileName)-64]) {
						continue
					}
					file := driveFile{ID: name, Name: fileName}
					if !tc.legacy {
						file.Properties = map[string]string{"sync_name": name}
					}
					files = append(files, file)
				}
				_ = json.NewEncoder(w).Encode(map[string]any{"files": files})
			}))
			defer server.Close()
			endpoint, err := url.Parse(server.URL)
			if err != nil {
				t.Fatal(err)
			}
			session.client.Transport = driveTestTransport(func(r *http.Request) (*http.Response, error) {
				r.URL.Scheme, r.URL.Host = endpoint.Scheme, endpoint.Host
				return server.Client().Transport.RoundTrip(r)
			})

			result, err := session.AutoEnableSync(context.Background(), root)
			if err != nil || result.State != tc.state {
				t.Fatalf("unexpected auto setup result: %+v, %v", result, err)
			}
			if tc.state == "choose" && len(result.Targets) != len(tc.names) {
				t.Fatalf("unexpected choices: %v", result.Targets)
			}
			if tc.state == "enabled" && result.Name != tc.name {
				t.Fatalf("unexpected enabled name: %q", result.Name)
			}
			status, err := WorkspaceSyncStatus(root)
			if err != nil || status.Name != tc.name || status.Enabled != (tc.name != "" && !tc.stop) {
				t.Fatalf("unexpected saved status: %+v, %v", status, err)
			}
			var link workspaceLink
			if status.Name != "" {
				err = canonical.WithWriter(root, func(w *canonical.Writer) error {
					var err error
					link, err = readLink(w)
					if link.Account != accountHash(value) {
						t.Error("link was not tied to the signed-in account")
					}
					return err
				})
				if err != nil {
					t.Fatal(err)
				}
			}
			if tc.state == "enabled" && tc.remote {
				ctx := context.Background()
				id := canonical.Hash(body)
				drive := &memoryDrive{files: map[string]driveRevision{}, data: map[string]revision{}}
				if err := drive.create(ctx, id, item, body); err != nil {
					t.Fatal(err)
				}
				status, err := syncWithStore(ctx, root, link, drive)
				if err != nil || status.Conflicts != 0 || len(drive.files) != 1 {
					t.Fatalf("first sync branched: %+v, %v", status, err)
				}
				err = canonical.WithWriter(root, func(w *canonical.Writer) error {
					local, err := decisionlog.ReadSnapshot(w)
					if err == nil && snapshotHash(local) != snapshotHash(item.Snapshot) {
						t.Error("first sync did not restore the remote snapshot")
					}
					return err
				})
				if err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

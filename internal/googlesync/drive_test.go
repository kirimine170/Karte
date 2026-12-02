package googlesync

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
)

func TestDriveAppDataRequestContract(t *testing.T) {
	item := revision{Parent: strings.Repeat("a", 64), Snapshot: decisionlog.Snapshot{Records: map[string]decisionlog.Record{}}}
	raw, err := json.Marshal(item)
	if err != nil {
		t.Fatal(err)
	}
	id := canonical.Hash(raw)
	prefix := "karte-decisions-test-"
	mux := http.NewServeMux()
	mux.HandleFunc("POST /upload", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("uploadType") != "multipart" {
			t.Error("expected multipart Drive upload")
		}
		mediaType, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		if err != nil || mediaType != "multipart/related" {
			t.Error("unexpected upload content type")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		reader := multipart.NewReader(r.Body, params["boundary"])
		metadata, err := reader.NextPart()
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		var file struct {
			Name       string            `json:"name"`
			Parents    []string          `json:"parents"`
			Properties map[string]string `json:"appProperties"`
		}
		if json.NewDecoder(metadata).Decode(&file) != nil || file.Name != prefix+id ||
			len(file.Parents) != 1 || file.Parents[0] != "appDataFolder" {
			t.Error("upload was not restricted to Drive app data")
		}
		if file.Properties["sync_name"] != "fixture" || file.Properties["parent"] != item.Parent {
			t.Errorf("unexpected app properties: %v", file.Properties)
		}
		part, err := reader.NextPart()
		if err != nil {
			t.Error(err)
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		content, err := io.ReadAll(part)
		if err != nil || canonical.Hash(content) != id {
			t.Error("uploaded revision bytes do not match the content hash")
		}
		_, _ = io.WriteString(w, `{"id":"file-id"}`)
	})
	mux.HandleFunc("GET /files", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("spaces") != "appDataFolder" || !strings.Contains(r.URL.Query().Get("q"), prefix) {
			t.Error("list was not restricted to the sync namespace")
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"files": []driveFile{{ID: "file-id", Name: prefix + id, Properties: map[string]string{"parent": item.Parent}}}})
	})
	mux.HandleFunc("GET /files/file-id", func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Query().Get("alt") != "media" {
			t.Error("expected revision download")
		}
		_, _ = w.Write(raw)
	})
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer test-token" {
			t.Error("Drive request did not authenticate")
		}
		mux.ServeHTTP(w, r)
	}))
	defer server.Close()
	drive := driveStore{client: server.Client(), token: "test-token", name: "fixture", prefix: prefix, filesURL: server.URL + "/files", uploadURL: server.URL + "/upload"}
	ctx := context.Background()
	if err := drive.create(ctx, id, item, raw); err != nil {
		t.Fatal(err)
	}
	files, err := drive.list(ctx)
	if err != nil || len(files) != 1 {
		t.Fatalf("failed to enumerate revision: %v", err)
	}
	result, err := drive.read(ctx, files[id])
	if err != nil || result.Snapshot.Records == nil {
		t.Fatalf("failed to download revision: %v", err)
	}
}

func TestDriveSyncTargetsAcrossPages(t *testing.T) {
	hash := canonical.Hash([]byte("fixture"))
	other := canonical.Hash([]byte("legacy"))
	first := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	last := first.Add(time.Hour)
	one := strings.Repeat("a", 64)
	two := strings.Repeat("b", 64)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query()
		if query.Get("spaces") != "appDataFolder" || !strings.Contains(query.Get("q"), drivePrefix) ||
			!strings.Contains(query.Get("fields"), "modifiedTime") {
			t.Errorf("unexpected target query: %v", query)
		}
		var files []driveFile
		next := ""
		switch query.Get("pageToken") {
		case "":
			next = "next"
			files = []driveFile{
				{Name: drivePrefix + hash + "-" + one, Properties: map[string]string{"sync_name": "fixture"}, Modified: first},
			}
		case "next":
			files = []driveFile{
				{Name: drivePrefix + hash + "-" + one, Modified: first},
				{Name: drivePrefix + hash + "-" + two, Modified: last},
				{Name: drivePrefix + other + "-" + one, Properties: map[string]string{"sync_name": "fixture"}, Modified: first},
				{Name: drivePrefix + "unrelated"},
			}
		default:
			t.Errorf("unexpected page token: %v", query)
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"nextPageToken": next, "files": files})
	}))
	defer server.Close()
	store := driveStore{client: server.Client(), filesURL: server.URL}
	targets, err := store.listTargets(context.Background())
	if err != nil || len(targets) != 2 {
		t.Fatalf("unexpected targets: %v, %v", targets, err)
	}
	if targets[0] != (SyncTarget{Hash: hash, Name: "fixture", Versions: 2, Modified: last.Format(time.RFC3339Nano)}) ||
		targets[1] != (SyncTarget{Hash: other, Versions: 1, Modified: first.Format(time.RFC3339Nano)}) {
		t.Fatalf("unexpected target summaries: %v", targets)
	}
}

type driveTestTransport func(*http.Request) (*http.Response, error)

func (transport driveTestTransport) RoundTrip(r *http.Request) (*http.Response, error) {
	return transport(r)
}

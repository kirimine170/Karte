package googledrive

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestAutomaticFolderSyncWritesKarteDataDirectories(t *testing.T) {
	const root, karte, nested = "my-drive", "karte", "nested"
	const reportName = "2026-11-26.md"
	const reportPath = "content/agents/demo/reports/" + reportName
	reportData := []byte("---\nproject: agents\nkind: report\nauthor_id: demo\ntags: [report, daily]\n---\n\n# Sample report\n")
	type sample struct {
		kind                  Kind
		name, localName, mime string
		data                  []byte
	}
	samples := []sample{
		{Markdown, "note.md", "note.md", "text/markdown", []byte("# Drive synchronization\n")},
		{Markdown, "alias.markdown", "alias.md", "text/plain", []byte("# Markdown alias\n")},
		{Sheet, "table", "table.csv", sheetMIME, []byte("name,value\nexample,21\n")},
	}
	for _, entry := range []struct{ ext, mime string }{
		{"jpg", "image/jpeg"}, {"jpeg", "image/jpeg"}, {"png", "image/png"},
		{"gif", "image/gif"}, {"webp", "image/webp"},
	} {
		data, err := base64.StdEncoding.DecodeString(folderTestPhoto(t, entry.mime))
		if err != nil {
			t.Fatal(err)
		}
		name := "photo." + entry.ext
		samples = append(samples, sample{Photo, name, name, entry.mime, data})
	}
	type remote struct {
		File
		data []byte
	}
	files := map[string]remote{
		"root":    {File: File{ID: root, MIME: folderMIME}},
		karte:     {File: File{ID: karte, Name: "Karte", MIME: folderMIME, Parents: []string{root}}},
		nested:    {File: File{ID: nested, Name: "Incoming", MIME: folderMIME, Parents: []string{karte}}},
		"outside": {File: File{ID: "outside", Name: "excluded.md", MIME: "text/markdown", Parents: []string{root}}},
		"unsafe":  {File: File{ID: "unsafe", Name: "../escape.md", MIME: "text/markdown", Parents: []string{nested}}},
	}
	for i, item := range samples {
		id := fmt.Sprintf("external-%d", i)
		files[id] = remote{File{ID: id, Name: item.name, MIME: item.mime, Parents: []string{nested}}, item.data}
	}
	folderParents := map[string]string{"Outgoing": karte, "agents": karte, "demo": "agents", "reports": "demo"}
	var mu sync.Mutex
	var uploads []remote
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		defer mu.Unlock()
		route := r.URL.Path
		switch {
		case route == "/files" && r.Method == http.MethodGet:
			var result []File
			for _, file := range files {
				for _, parent := range file.Parents {
					if r.URL.Query().Get("q") == "trashed = false and '"+parent+"' in parents" {
						result = append(result, file.File)
					}
				}
			}
			_ = json.NewEncoder(w).Encode(map[string][]File{"files": result})
		case route == "/files" && r.Method == http.MethodPost:
			var folder File
			if json.NewDecoder(r.Body).Decode(&folder) != nil || folderParents[folder.Name] == "" || folder.MIME != folderMIME || !slices.Equal(folder.Parents, []string{folderParents[folder.Name]}) {
				t.Errorf("invalid new folder: %+v", folder)
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			folder.ID = strings.ToLower(folder.Name)
			files[folder.ID] = remote{File: folder}
			_ = json.NewEncoder(w).Encode(folder)
		case route == "/upload/files" && r.Method == http.MethodPost:
			file, mediaType, data := driveUpload(t, r)
			parent := "outgoing"
			if file.Name == reportName {
				parent = "reports"
				if file.MIME != "text/markdown" || !strings.Contains(file.Description, "Karte tags:") {
					t.Errorf("report MIME or tags missing: %+v", file)
				}
			}
			if !slices.Equal(file.Parents, []string{parent}) || file.AppProperties[folderSyncProperty] == "" {
				t.Errorf("unexpected upload metadata: %+v", file)
			}
			if file.MIME == sheetMIME && !strings.HasPrefix(mediaType, "text/csv") {
				t.Error("CSV upload was not converted to a Google spreadsheet")
			}
			file.ID = fmt.Sprintf("uploaded-%d", len(uploads))
			stored := remote{file, data}
			files[file.ID] = stored
			uploads = append(uploads, stored)
			if file.MIME == "image/gif" {
				// Drive accepts the upload, but the response to Karte is lost.
				w.WriteHeader(http.StatusBadGateway)
				return
			}
			_ = json.NewEncoder(w).Encode(file)
		case r.Method == http.MethodGet && strings.HasPrefix(route, "/files/"):
			id := strings.TrimSuffix(strings.TrimPrefix(route, "/files/"), "/export")
			file, ok := files[id]
			if !ok {
				http.NotFound(w, r)
				return
			}
			if r.URL.Query().Get("alt") == "media" || strings.HasSuffix(route, "/export") {
				if (file.MIME == sheetMIME) != (r.URL.Query().Get("mimeType") == "text/csv") {
					t.Errorf("wrong download mechanism for %s", file.MIME)
				}
				_, _ = w.Write(file.data)
			} else {
				_ = json.NewEncoder(w).Encode(file.File)
			}
		default:
			t.Errorf("unexpected request %s %s", r.Method, route)
			http.NotFound(w, r)
		}
	}))
	defer server.Close()

	dataDir := t.TempDir()
	put := func(rel string, data []byte) {
		t.Helper()
		file := filepath.Join(dataDir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(file, data, 0644); err != nil {
			t.Fatal(err)
		}
		settled := time.Now().Add(-5 * time.Second)
		if err := os.Chtimes(file, settled, settled); err != nil {
			t.Fatal(err)
		}
	}
	put("content/agents/demo/reports/2026-11-25.md", reportData)
	put("content/README.md", []byte("# Existing local-only document\n"))
	put("content/Incoming/note.md", []byte("# Existing note with same name\n"))
	account := Account{Email: "sync@example.invalid", PermissionID: "sync-user"}
	reader := NewRelationIndex()
	reader.service.driveURL, reader.service.account = server.URL, account
	reader.service.token = token{AccessToken: "reader", expiresAt: time.Now().Add(time.Hour)}
	writer := formatTestService(server.URL)
	engine, err := NewFolderSync(t.Context(), dataDir, karte, reader, writer)
	if err != nil {
		t.Fatal(err)
	}
	if err := engine.SetResume(true); err != nil {
		t.Fatal(err)
	}
	put(reportPath, reportData)
	put("content/.decision-log/private.md", []byte("# Private decision\n"))
	for _, item := range samples {
		name := item.name
		if item.kind == Sheet {
			name = item.localName
		}
		put(syncLocalDir(item.kind)+"/Outgoing/"+name, item.data)
	}
	readOnly, err := engine.Run(t.Context())
	if err != nil || readOnly.Downloaded != len(samples) || readOnly.WriterReady || readOnly.Uploaded != 0 {
		t.Fatalf("read-only cycle: %+v %v", readOnly, err)
	}
	for _, item := range samples {
		file := filepath.Join(dataDir, syncLocalDir(item.kind), "Incoming", item.localName)
		if item.name == "note.md" {
			if got, err := os.ReadFile(file); err != nil || string(got) != "# Existing note with same name\n" {
				t.Fatalf("synchronization changed existing local data: %q %v", got, err)
			}
			matches, err := filepath.Glob(filepath.Join(filepath.Dir(file), "note (Drive *).md"))
			if err != nil || len(matches) != 1 {
				t.Fatalf("missing collision-safe download: %v %v", matches, err)
			}
			file = matches[0]
		}
		if got, err := os.ReadFile(file); err != nil || !bytes.Equal(got, item.data) {
			t.Fatalf("missing or invalid local copy %s: %v", file, err)
		}
	}
	if _, err := os.Stat(filepath.Join(dataDir, "content", "escape.md")); !os.IsNotExist(err) {
		t.Fatalf("unsafe filename escaped its folder: %v", err)
	}
	writer.account = account
	result, err := engine.Run(t.Context())
	if err != nil || result.Uploaded != len(samples) || result.Downloaded != 0 {
		t.Fatalf("write cycle: %+v %v", result, err)
	}
	if len(engine.state.Pending) != 1 || engine.state.Pending[localSyncKey("data/image/Outgoing/photo.gif")] == "" {
		t.Fatalf("lost upload response should leave one pending operation: %v", engine.state.Pending)
	}
	engine.Close()
	if id, err := ResumeFolderID(dataDir, account); err != nil || id != karte {
		t.Fatalf("resume for same account: %q %v", id, err)
	}
	if id, err := ResumeFolderID(dataDir, Account{Email: "other@example.invalid"}); err != nil || id != "" {
		t.Fatalf("resume for different account: %q %v", id, err)
	}
	resumed, err := NewFolderSync(t.Context(), dataDir, karte, reader, writer)
	if err != nil {
		t.Fatal(err)
	}
	defer resumed.Close()
	result, err = resumed.Run(t.Context())
	if err != nil || result.Downloaded != 0 || result.Uploaded != 0 || len(resumed.state.Pending) != 0 {
		t.Fatalf("resume did not reconcile the interrupted upload: %+v %v", result, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if err := resumed.SetResume(false); err != nil {
		t.Fatal(err)
	}
	if id, err := ResumeFolderID(dataDir, account); err != nil || id != "" {
		t.Fatalf("resume after explicit stop: %q %v", id, err)
	}
	if len(uploads) != len(samples)+1 {
		t.Fatalf("unexpected remote upload count: %d", len(uploads))
	}
	if !slices.ContainsFunc(uploads, func(upload remote) bool {
		return upload.Name == reportName && bytes.Equal(upload.data, reportData)
	}) {
		t.Error("missing newly created agent report")
	}
	for _, item := range samples {
		if !slices.ContainsFunc(uploads, func(upload remote) bool { return upload.Name == item.name && bytes.Equal(upload.data, item.data) }) {
			t.Errorf("missing remote file %s", item.name)
		}
	}
}

func TestFolderSyncRetriesFailedUpload(t *testing.T) {
	for _, tc := range []struct {
		name   string
		status int
	}{
		{"rate limited", http.StatusTooManyRequests},
		{"dial failed", 0},
		{"unknown result", http.StatusBadGateway},
	} {
		t.Run(tc.name, func(t *testing.T) {
			const local = "content/retry.md"
			var stored []File
			var operations []string
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch r.URL.Path {
				case "/files/root":
					_ = json.NewEncoder(w).Encode(File{ID: "my-drive", MIME: folderMIME})
				case "/files/karte":
					_ = json.NewEncoder(w).Encode(File{ID: "karte", MIME: folderMIME, Parents: []string{"my-drive"}})
				case "/files":
					_ = json.NewEncoder(w).Encode(map[string][]File{"files": stored})
				case "/upload/files":
					file, _, _ := driveUpload(t, r)
					operations = append(operations, file.AppProperties[folderSyncProperty])
					if len(operations) == 1 && tc.status != 0 {
						w.WriteHeader(tc.status)
						return
					}
					file.ID = "uploaded"
					stored = append(stored, file)
					_ = json.NewEncoder(w).Encode(file)
				default:
					t.Errorf("unexpected request %s %s", r.Method, r.URL.Path)
					http.NotFound(w, r)
				}
			}))
			defer server.Close()

			account := Account{Email: "sync@example.invalid", PermissionID: "sync-user"}
			reader := NewRelationIndex()
			reader.service.driveURL, reader.service.account = server.URL, account
			reader.service.token = token{AccessToken: "reader", expiresAt: time.Now().Add(time.Hour)}
			writer := formatTestService(server.URL)
			writer.account = account
			client := writer.http
			if tc.status == 0 {
				writer.http = &http.Client{Transport: &http.Transport{
					DialContext: func(context.Context, string, string) (net.Conn, error) {
						return nil, &net.OpError{Op: "dial", Net: "tcp", Err: errors.New("connection refused")}
					},
				}}
			}
			dir := t.TempDir()
			engine, err := NewFolderSync(t.Context(), dir, "karte", reader, writer)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { _ = engine.Close() })
			filename := filepath.Join(dir, filepath.FromSlash(local))
			if err := os.WriteFile(filename, []byte("# Retry\n"), 0644); err != nil {
				t.Fatal(err)
			}
			settled := time.Now().Add(-5 * time.Second)
			if err := os.Chtimes(filename, settled, settled); err != nil {
				t.Fatal(err)
			}
			first, err := engine.Run(t.Context())
			if err != nil || first.Uploaded != 0 || first.Issues != 1 {
				t.Fatalf("first scan: %+v %v", first, err)
			}
			writer.http = client
			if err := engine.Close(); err != nil {
				t.Fatal(err)
			}
			resumed, err := NewFolderSync(t.Context(), dir, "karte", reader, writer)
			if err != nil {
				t.Fatal(err)
			}
			defer resumed.Close()
			pending := resumed.state.Pending[local]
			if (pending != "") != (tc.status == http.StatusBadGateway) {
				t.Fatalf("unexpected saved pending operation: %q", pending)
			}
			second, err := resumed.Run(t.Context())
			if err != nil || second.Uploaded != 1 || second.Issues != 0 || len(resumed.state.Pending) != 0 {
				t.Fatalf("retry scan: %+v %v", second, err)
			}
			third, err := resumed.Run(t.Context())
			if err != nil || third.Downloaded != 0 || third.Uploaded != 0 || third.Issues != 0 {
				t.Fatalf("scan after retry: %+v %v", third, err)
			}
			server.Close()
			if len(stored) != 1 {
				t.Fatalf("remote file count: %d", len(stored))
			}
			if tc.status == http.StatusBadGateway && (len(operations) != 2 || operations[0] != pending || operations[1] != pending) {
				t.Fatalf("retry did not reuse the pending operation: %v", operations)
			}
		})
	}
}

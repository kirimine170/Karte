package personalsync

import (
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
)

const testKey = "kp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaA"

type remoteFixture struct {
	mu     sync.Mutex
	docs   map[string]document
	tick   int
	before func(http.ResponseWriter, *http.Request) bool
}

func (f *remoteFixture) put(id string, n note) document {
	f.tick++
	value := document{n.normalized(), version{id, time.Unix(1, int64(f.tick)*int64(time.Millisecond)).UTC().Format("2006-01-02T15:04:05.000Z")}}
	f.docs[id] = value
	return value
}

func (f *remoteFixture) ServeHTTP(w http.ResponseWriter, req *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if req.Header.Get("Authorization") != "Bearer "+testKey || !strings.HasPrefix(req.URL.Path, "/@test-user/api/docs") {
		w.WriteHeader(401)
		return
	}
	if f.before != nil && f.before(w, req) {
		return
	}
	id := strings.TrimPrefix(req.URL.Path, "/@test-user/api/docs")
	id = strings.TrimPrefix(id, "/")
	current, found := f.docs[id]
	var input document
	if req.Method != "GET" && json.NewDecoder(req.Body).Decode(&input) != nil {
		w.WriteHeader(400)
		return
	}
	switch req.Method {
	case "GET":
		if id == "" {
			versions := make([]version, 0, len(f.docs))
			for _, id := range slices.Sorted(maps.Keys(f.docs)) {
				versions = append(versions, f.docs[id].version)
			}
			_ = json.NewEncoder(w).Encode(page{Docs: versions})
		} else if found {
			_ = json.NewEncoder(w).Encode(current)
		} else {
			w.WriteHeader(404)
		}
	case "POST":
		if _, exists := f.docs[input.ID]; input.ID == "" || exists {
			w.WriteHeader(409)
			return
		}
		w.WriteHeader(201)
		_ = json.NewEncoder(w).Encode(f.put(input.ID, input.note).version)
	case "PUT", "DELETE":
		if !found {
			w.WriteHeader(404)
		} else if input.UpdatedAt != current.UpdatedAt {
			w.WriteHeader(409)
		} else if req.Method == "DELETE" {
			delete(f.docs, id)
			w.WriteHeader(204)
		} else {
			_ = json.NewEncoder(w).Encode(f.put(id, input.note).version)
		}
	}
}

type syncFixture struct {
	*remoteFixture
	dir, account, notes string
	c                   client
}

func setup(t *testing.T) syncFixture {
	t.Helper()
	f := &remoteFixture{docs: make(map[string]document)}
	server := httptest.NewServer(f)
	t.Cleanup(server.Close)
	conn, err := configure(server.URL, "@Test-User", testKey, connection{})
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	account := filepath.Join(dir, accountPath(conn))
	return syncFixture{f, dir, account, filepath.Join(account, "notes"), newClient(conn)}
}

func (f syncFixture) sync(t *testing.T) state {
	t.Helper()
	if err := synchronize(t.Context(), f.dir, f.c); err != nil {
		t.Fatal(err)
	}
	raw := readFile(t, filepath.Join(f.account, stateFile))
	var data state
	if err := json.Unmarshal(raw, &data); err != nil || data.Last == nil {
		t.Fatalf("invalid state: %s, %v", raw, err)
	}
	return data
}

func writeFile(t *testing.T, path string, contents []byte) {
	t.Helper()
	if err := os.WriteFile(path, contents, 0600); err != nil {
		t.Fatal(err)
	}
}

func readFile(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestSyncRoundTripAndDeletes(t *testing.T) {
	f := setup(t)
	initial := note{"日本語 \"引用\"\n二行目", "\n---\ntitle: title\n---\n絵文字🙂\n\n"}
	f.put("prefix-remote", initial)
	data := f.sync(t)
	if data.Last.Pulled != 1 || data.Last.Error != "" {
		t.Fatalf("pull: %+v", data.Last)
	}
	pulled := filepath.Join(f.notes, data.Docs["prefix-remote"].Path)
	if string(readFile(t, pulled)) != string(markdown(initial)) {
		t.Fatal("pull changed Markdown")
	}

	local := note{"  変えたタイトル  ", "line\r\n\r\n"}
	writeFile(t, pulled, markdown(local))
	newPath := filepath.Join(f.notes, "新しいノート.md")
	writeFile(t, newPath, []byte("# 追記\n"))
	data = f.sync(t)
	if data.Last.Pushed != 2 || len(f.docs) != 2 || f.docs["prefix-remote"].note != local.normalized() {
		t.Fatalf("push: %+v, %+v", data.Last, f.docs)
	}
	var newID string
	for id, doc := range f.docs {
		if doc.Title == "新しいノート" && doc.Body == "# 追記\n" {
			newID = id
		}
	}
	if newID == "" {
		t.Fatal("local note not uploaded")
	}
	updated := note{"remote title", "new body"}
	f.put("prefix-remote", updated)
	data = f.sync(t)
	if data.Last.Pulled != 1 || string(readFile(t, pulled)) != string(markdown(updated)) {
		t.Fatalf("remote update: %+v", data.Last)
	}

	if err := os.Remove(newPath); err != nil {
		t.Fatal(err)
	}
	delete(f.docs, "prefix-remote")
	data = f.sync(t)
	if data.Last.Error != "" || data.Last.LocalDeleted != 1 {
		t.Fatalf("delete: %+v", data.Last)
	}
	if _, err := os.Stat(pulled); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("local file remains: %v", err)
	}
	if runtime.GOOS == "windows" {
		if data.Last.RemoteDeleted != 0 || data.Last.Pulled != 1 || len(f.docs) != 1 ||
			data.Docs[newID].Path != filepath.Base(newPath) ||
			string(readFile(t, newPath)) != string(markdown(f.docs[newID].note)) {
			t.Fatalf("missing file was not restored: %+v", data.Last)
		}
	} else if data.Last.RemoteDeleted != 1 || len(data.Docs) != 0 || len(f.docs) != 0 {
		t.Fatalf("remote file remains: %+v", data.Last)
	}
}

func TestSyncConflictAndDeletionWithEdits(t *testing.T) {
	f := setup(t)
	for _, id := range []string{"updated-both", "deleted-here", "deleted-there"} {
		f.put(id, note{id, "first"})
	}
	data := f.sync(t)
	path := func(id string) string { return filepath.Join(f.notes, data.Docs[id].Path) }
	local := note{"Local", "keep me"}
	writeFile(t, path("updated-both"), markdown(local))
	writeFile(t, path("deleted-there"), markdown(local))
	if err := os.Remove(path("deleted-here")); err != nil {
		t.Fatal(err)
	}
	other := note{"Remote", "keep me too"}
	// Change Personal after listing so the local edits and removals still race.
	missingRequest := http.MethodDelete
	if runtime.GOOS == "windows" {
		missingRequest = http.MethodGet
	}
	f.mu.Lock()
	f.before = func(_ http.ResponseWriter, req *http.Request) bool {
		id := filepath.Base(req.URL.Path)
		if req.Method == http.MethodPut && id == "updated-both" || req.Method == missingRequest && id == "deleted-here" {
			f.put(id, other)
		}
		return false
	}
	delete(f.docs, "deleted-there")
	f.mu.Unlock()
	data = f.sync(t)
	if data.Last.Error != "" || len(data.Last.Conflicts) != 3 || data.Last.Pulled != 1 {
		t.Fatalf("conflicts: %+v", data.Last)
	}
	if f.docs["updated-both"].note != other || string(readFile(t, path("updated-both"))) != string(markdown(local)) ||
		string(readFile(t, path("deleted-there"))) != string(markdown(local)) ||
		string(readFile(t, path("deleted-here"))) != string(markdown(other)) {
		t.Fatal("an edited side was lost")
	}
	matches, err := filepath.Glob(filepath.Join(f.account, "conflicts", "*.md"))
	if err != nil || len(matches) != 1 || string(readFile(t, matches[0])) != string(markdown(other)) {
		t.Fatalf("conflict copy: %v, %v", matches, err)
	}
	data = f.sync(t)
	if len(data.Last.Conflicts) != 2 || data.Last.Pushed != 0 {
		t.Fatalf("unresolved conflicts: %+v", data.Last)
	}
	writeFile(t, path("updated-both"), markdown(other))
	if err := os.Remove(path("deleted-there")); err != nil {
		t.Fatal(err)
	}
	data = f.sync(t)
	if len(data.Last.Conflicts) != 0 || data.Last.Error != "" {
		t.Fatalf("resolved conflicts: %+v", data.Last)
	}
}

func TestSyncRetriesCreateWithSameID(t *testing.T) {
	f := setup(t)
	f.sync(t)
	path := filepath.Join(f.notes, "New.md")
	writeFile(t, path, []byte("first request"))
	f.mu.Lock()
	f.before = func(w http.ResponseWriter, req *http.Request) bool {
		if req.Method != "POST" {
			return false
		}
		var input document
		if err := json.NewDecoder(req.Body).Decode(&input); err != nil {
			w.WriteHeader(400)
			return true
		}
		f.put(input.ID, input.note)
		w.WriteHeader(503)
		f.before = nil
		return true
	}
	f.mu.Unlock()
	data := f.sync(t)
	if data.Last.Error == "" || len(data.Docs) != 1 || len(f.docs) != 1 {
		t.Fatalf("missing pending create: %+v", data.Last)
	}
	writeFile(t, path, []byte("next request"))
	data = f.sync(t)
	if data.Last.Error != "" || data.Last.Pushed != 1 || len(f.docs) != 1 {
		t.Fatalf("retry: %+v, %+v", data.Last, f.docs)
	}
	for _, doc := range f.docs {
		if doc.Body != "next request" {
			t.Fatal("local change after the lost response was skipped")
		}
	}
}

func TestSyncChecksLocalFilesBeforeDeletingOrReplacing(t *testing.T) {
	f := setup(t)
	f.put("remote", note{"remote", "first"})
	data := f.sync(t)
	path := filepath.Join(f.notes, data.Docs["remote"].Path)
	f.mu.Lock()
	f.put("remote", note{"remote", "updated"})
	f.before = func(_ http.ResponseWriter, req *http.Request) bool {
		if strings.HasSuffix(req.URL.Path, "/remote") {
			_ = os.WriteFile(path, []byte("local edit during pull"), 0600)
		}
		return false
	}
	f.mu.Unlock()
	data = f.sync(t)
	if data.Last.Error == "" || string(readFile(t, path)) != "local edit during pull" {
		t.Fatalf("local edit during pull lost: %+v", data.Last)
	}
	f.mu.Lock()
	f.before = nil
	f.mu.Unlock()
	outside := filepath.Join(t.TempDir(), "outside.md")
	writeFile(t, outside, []byte("outside"))
	if err := os.Remove(path); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, path); err != nil {
		t.Skipf("symlinks unavailable: %v", err)
	}
	data = f.sync(t)
	if data.Last.Error == "" || string(readFile(t, outside)) != "outside" || len(f.docs) != 1 {
		t.Fatalf("unsafe symlink handling: %+v", data.Last)
	}
	if err := os.Rename(f.notes, f.notes+".moved"); err != nil {
		t.Fatal(err)
	}
	data = f.sync(t)
	if data.Last.Error == "" || len(f.docs) != 1 {
		t.Fatalf("missing folder propagated as deletions: %+v", data.Last)
	}
}

func TestConnectionAndRedirect(t *testing.T) {
	for _, id := range []string{"test-user", "@Test-User", DefaultBase + "/@test-user"} {
		conn, err := configure("", id, testKey, connection{})
		if err != nil || conn.Handle != "test-user" || conn.Base != DefaultBase {
			t.Fatalf("%q: %+v, %v", id, conn, err)
		}
	}
	for _, input := range [][2]string{
		{"http://example.com", "test-user"},
		{"https://example.com", DefaultBase + "/@test-user"},
		{"https://example.com", "test--user"},
		{"https://user@example.com", "test-user"},
	} {
		if _, err := configure(input[0], input[1], testKey, connection{}); err == nil {
			t.Fatalf("accepted an invalid connection: %q", input)
		}
	}
	other := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Error("sync followed a redirect")
		w.WriteHeader(200)
	}))
	defer other.Close()
	from := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, other.URL, http.StatusTemporaryRedirect)
	}))
	defer from.Close()
	s := Service{}
	if err := s.Test(t.Context(), t.TempDir(), from.URL, "test-user", testKey); err == nil || strings.Contains(err.Error(), testKey) {
		t.Fatal(fmt.Errorf("redirect should fail without the key in the error: %v", err))
	}
}

func TestSyncRecoversInterruptedLocalMove(t *testing.T) {
	f := setup(t)
	f.put("remote", note{"Remote", "first"})
	data := f.sync(t)
	name := data.Docs["remote"].Path
	path := filepath.Join(f.notes, name)
	backup := filepath.Join(f.account, "recovery")
	if err := os.Mkdir(backup, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(path, filepath.Join(backup, "interrupted.md")); err != nil {
		t.Fatal(err)
	}
	data.Pending = &pendingMove{Path: name, Backup: "interrupted.md"}
	raw, err := json.Marshal(data)
	if err != nil {
		t.Fatal(err)
	}
	writeFile(t, filepath.Join(f.account, stateFile), raw)
	data = f.sync(t)
	if data.Pending != nil || data.Last.RemoteDeleted != 0 || data.Last.Error != "" || len(f.docs) != 1 {
		t.Fatalf("interrupted move: %+v", data.Last)
	}
	if string(readFile(t, path)) != string(markdown(f.docs["remote"].note)) {
		t.Fatal("did not recover the original file")
	}
}

package foldersync

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"karte/internal/canonical"
)

type driveFixture struct {
	t           *testing.T
	files       map[string]remoteFile
	data        map[string][]byte
	writes      int
	failures    int
	beforeWrite func(http.ResponseWriter, *http.Request) bool
}

func (f *driveFixture) put(id, name, kind, parent, data, version string) {
	file := remoteFile{ID: id, Name: name, MIME: kind, DriveID: "shared-drive", Version: version}
	if parent != "" {
		file.Parents = []string{parent}
	}
	if !strings.HasPrefix(kind, "application/vnd.google-apps.") {
		file.Hash = canonical.Hash([]byte(data))
	}
	f.files[id], f.data[id] = file, []byte(data)
}

func (f *driveFixture) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if f.failures > 0 {
		f.failures--
		w.WriteHeader(http.StatusServiceUnavailable)
		return
	}
	q := r.URL.Query()
	if q.Get("supportsAllDrives") != "true" || r.Header.Get("Authorization") != "Bearer test" {
		f.t.Error("missing Drive request settings")
		w.WriteHeader(400)
		return
	}
	parts := strings.Split(strings.TrimPrefix(r.URL.Path, "/"), "/")
	if r.Method == http.MethodGet && len(parts) == 1 && parts[0] == "files" {
		parent := strings.Split(q.Get("q"), "'")[1]
		if q.Get("includeItemsFromAllDrives") != "true" || q.Get("corpora") != "drive" ||
			q.Get("driveId") != "shared-drive" || q.Get("spaces") != "drive" || f.files[parent].ID == "" {
			f.t.Errorf("unsafe listing request: %s", r.URL)
		}
		files := []remoteFile{}
		var next string
		for _, file := range f.files {
			if file.Trashed || !hasParent(file, parent) {
				continue
			}
			// Place a known file on its own page to exercise pagination.
			if file.ID == "note" && q.Get("pageToken") == "" {
				next = "more"
			} else if (file.ID == "note") == (q.Get("pageToken") == "more") {
				files = append(files, file)
			}
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"files": files, "nextPageToken": next})
		return
	}
	var id string
	if len(parts) == 2 {
		id = parts[1]
	}
	file := f.files[id]
	if r.Method == http.MethodGet && file.ID != "" {
		w.Header().Set("ETag", file.Version)
		if q.Get("alt") == "media" {
			if strings.HasPrefix(file.MIME, "application/vnd.google-apps.") {
				f.t.Error("downloaded a Google-native file")
			}
			_, _ = w.Write(f.data[id])
		} else {
			_ = json.NewEncoder(w).Encode(file)
		}
		return
	}
	if f.beforeWrite != nil && f.beforeWrite(w, r) {
		return
	}
	if id != "" && (file.ID == "" || r.Header.Get("If-Match") != file.Version) {
		w.WriteHeader(http.StatusPreconditionFailed)
		return
	}
	f.writes++
	if r.Method == http.MethodPatch && parts[0] == "files" {
		raw, _ := io.ReadAll(r.Body)
		if string(raw) != `{"trashed":true}` {
			f.t.Errorf("unexpected file update: %s", raw)
		}
		file.Trashed = true
		f.files[id] = file
		_ = json.NewEncoder(w).Encode(file)
		return
	}
	contentType, params, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	metadata := io.Reader(r.Body)
	var multi *multipart.Reader
	if contentType == "multipart/related" {
		multi = multipart.NewReader(r.Body, params["boundary"])
		first, err := multi.NextPart()
		if err != nil {
			f.t.Error(err)
			w.WriteHeader(400)
			return
		}
		metadata = first
	}
	var upload remoteFile
	if err := json.NewDecoder(metadata).Decode(&upload); err != nil {
		f.t.Error(err)
		w.WriteHeader(400)
		return
	}
	var content []byte
	if multi != nil {
		part, err := multi.NextPart()
		if err != nil {
			f.t.Error(err)
			w.WriteHeader(400)
			return
		}
		content, _ = io.ReadAll(part)
		upload.MIME = "application/octet-stream"
	}
	if id == "" {
		id = "new-" + upload.Name
		id = strings.ReplaceAll(id, ".", "-")
	} else {
		upload.Parents = file.Parents
	}
	if len(upload.Parents) != 1 || f.files[upload.Parents[0]].MIME != folderMIME {
		f.t.Errorf("created a file outside the selected tree: %+v", upload)
		w.WriteHeader(400)
		return
	}
	f.put(id, upload.Name, upload.MIME, upload.Parents[0], string(content), "written")
	_ = json.NewEncoder(w).Encode(f.files[id])
}

func fixture(t *testing.T) (string, *driveFixture, *Drive, Target) {
	t.Helper()
	f := &driveFixture{t: t, files: map[string]remoteFile{}, data: map[string][]byte{}}
	f.put("root", "Shared", folderMIME, "", "", "1")
	f.put("agents", "agents", folderMIME, "root", "", "1")
	f.put("agent", "KT-0004", folderMIME, "agents", "", "1")
	f.put("notes", "notes", folderMIME, "agent", "", "1")
	f.put("note", "a.md", "text/markdown", "notes", "first", "1")
	f.put("native", "Google Doc", "application/vnd.google-apps.document", "root", "", "1")
	server := httptest.NewServer(f)
	t.Cleanup(server.Close)
	drive := NewDrive(server.Client(), "test", server.URL+"/files", server.URL+"/upload")
	root := t.TempDir()
	if err := Add(context.Background(), root, "team", "https://drive.google.com/drive/u/0/folders/root", "account", drive); err != nil {
		t.Fatal(err)
	}
	targets, err := List(root)
	if err != nil || len(targets) != 1 || !targets[0].Enabled || targets[0].FolderID != "root" {
		t.Fatalf("targets = %+v, %v", targets, err)
	}
	return root, f, drive, targets[0]
}

func writeLocal(t *testing.T, root, name, content string) {
	t.Helper()
	file := filepath.Join(root, name)
	if err := os.MkdirAll(filepath.Dir(file), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func expectLocal(t *testing.T, root, name, expected string) {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(root, name))
	if err != nil || string(raw) != expected {
		t.Fatalf("%s = %q, %v", name, raw, err)
	}
}

const notePath = "content/shared/team/agents/KT-0004/notes/a.md"

func TestMirrorAndPersonalFiles(t *testing.T) {
	root, f, drive, target := fixture(t)
	personal := []string{"content/inbox/new.md", "content/personal.md", ".mdsys/decision-sync/link.json", ".mdsys/inbox/state.json", "content/shared/other/draft.md", "content/shared/team/.mdsys/private.json"}
	for _, name := range personal {
		writeLocal(t, root, name, name)
	}
	writeLocal(t, root, "content/shared/team/uploads/blob.bin", "\x00\xff")
	ctx := context.Background()
	if _, err := Sync(ctx, root, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	expectLocal(t, root, notePath, "first")
	for _, name := range personal {
		expectLocal(t, root, name, name)
	}
	if f.writes != 2 || string(f.data["new-blob-bin"]) != "\x00\xff" || f.files["new-uploads"].Parents[0] != "root" {
		t.Fatalf("unexpected uploads: %+v (%d writes)", f.files, f.writes)
	}
	targets, err := List(root)
	if err != nil || targets[0].LastSync == nil {
		t.Fatalf("last sync not recorded: %+v, %v", targets, err)
	}
	if err := os.Remove(filepath.Join(root, notePath)); err != nil {
		t.Fatal(err)
	}
	file := f.files["new-blob-bin"]
	file.Trashed = true
	f.files[file.ID] = file
	if _, err := Sync(ctx, root, targets[0], "account", drive); err != nil {
		t.Fatal(err)
	}
	if !f.files["note"].Trashed {
		t.Fatal("local deletion did not trash the shared Drive file")
	}
	if _, err := os.Stat(filepath.Join(root, "content/shared/team/uploads/blob.bin")); !os.IsNotExist(err) {
		t.Fatalf("remote deletion did not remove the local mirror file: %v", err)
	}
}

func TestConflictKeepsBothCopies(t *testing.T) {
	root, f, drive, target := fixture(t)
	ctx := context.Background()
	if _, err := Sync(ctx, root, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	writeLocal(t, root, notePath, "Mac")
	f.put("note", "a.md", "text/markdown", "notes", "bot", "2")
	if _, err := Sync(ctx, root, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	expectLocal(t, root, notePath, "Mac")
	archive := filepath.Join(configDir, "conflicts", "team", canonical.Hash([]byte("agents/KT-0004/notes/a.md")), canonical.Hash([]byte("bot")), "a.md")
	expectLocal(t, root, archive, "bot")
	targets, err := List(root)
	if err != nil || targets[0].Conflicts != 1 || f.writes != 0 || string(f.data["note"]) != "bot" {
		t.Fatalf("conflict was not preserved: %+v, %v", targets, err)
	}
	writeLocal(t, root, notePath, "bot")
	if _, err := Sync(ctx, root, targets[0], "account", drive); err != nil {
		t.Fatal(err)
	}
	targets, err = List(root)
	if err != nil || targets[0].Conflicts != 0 {
		t.Fatalf("resolved conflict still counted: %+v, %v", targets, err)
	}
	expectLocal(t, root, archive, "bot")
}

func TestRejectsPathEscape(t *testing.T) {
	root, f, drive, target := fixture(t)
	ctx := context.Background()
	for _, name := range []string{"..", "../escape.md", "a\\..\\escape.md"} {
		f.put("escape", name, "text/markdown", "root", "escape", "1")
		if _, err := Sync(ctx, root, target, "account", drive); err == nil {
			t.Fatalf("accepted remote name %q", name)
		}
	}
	delete(f.files, "escape")
	if _, err := ParseFolder("../other", "root"); err == nil {
		t.Fatal("accepted unsafe target name")
	}
	outside := filepath.Join(root, "content", "inbox")
	writeLocal(t, root, "content/inbox/secret.md", "private")
	if err := os.Symlink(outside, filepath.Join(root, mirrorPath("team"), "link")); err == nil {
		if _, err := Sync(ctx, root, target, "account", drive); err == nil {
			t.Fatal("accepted a symlink out of the mirror")
		}
	}
	if f.writes != 0 {
		t.Fatal("unsafe paths triggered remote writes")
	}
	expectLocal(t, root, "content/inbox/secret.md", "private")
}

func TestConcurrentDriveWriteIsNotOverwritten(t *testing.T) {
	root, f, drive, target := fixture(t)
	ctx := context.Background()
	if _, err := Sync(ctx, root, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	writeLocal(t, root, notePath, "Mac")
	f.beforeWrite = func(w http.ResponseWriter, r *http.Request) bool {
		f.put("note", "a.md", "text/markdown", "notes", "bot in flight", "2")
		if r.Header.Get("If-Match") == "2" {
			t.Error("mutation matched the wrong version")
		}
		w.WriteHeader(http.StatusPreconditionFailed)
		return true
	}
	if _, err := Sync(ctx, root, target, "account", drive); err == nil {
		t.Fatal("expected Drive to reject the stale update")
	}
	f.beforeWrite = nil
	if _, err := Sync(ctx, root, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	expectLocal(t, root, notePath, "Mac")
	targets, err := List(root)
	if err != nil || targets[0].Conflicts != 1 || string(f.data["note"]) != "bot in flight" {
		t.Fatalf("unexpected state after concurrent update: %+v, %v", targets, err)
	}
}

func TestChangesOnOneSideAndTargetControls(t *testing.T) {
	root, f, drive, target := fixture(t)
	ctx := context.Background()
	run := func() {
		t.Helper()
		targets, err := List(root)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := Sync(ctx, root, targets[0], "account", drive); err != nil {
			t.Fatal(err)
		}
	}
	run()
	f.put("note", "a.md", "text/markdown", "notes", "remote edit", "2")
	run()
	expectLocal(t, root, notePath, "remote edit")
	writeLocal(t, root, notePath, "local edit")
	run()
	if string(f.data["note"]) != "local edit" || f.writes != 1 {
		t.Fatal("local edit did not update the existing remote file")
	}
	if err := SetEnabled(root, "team", "", false); err != nil {
		t.Fatal(err)
	}
	targets, err := List(root)
	if err != nil || targets[0].Enabled {
		t.Fatalf("target did not pause: %+v, %v", targets, err)
	}
	if _, err := Sync(ctx, root, targets[0], "account", drive); err == nil {
		t.Fatal("synced a paused target")
	}
	if err := SetEnabled(root, "team", "different-account", true); err == nil {
		t.Fatal("resumed another account's target")
	}
	if err := SetEnabled(root, "team", target.Account, true); err != nil {
		t.Fatal(err)
	}
	if err := Remove(root, "team"); err != nil {
		t.Fatal(err)
	}
	targets, err = List(root)
	if err != nil || len(targets) != 0 {
		t.Fatalf("target was not removed: %+v, %v", targets, err)
	}
	expectLocal(t, root, notePath, "local edit")
}

func TestReportsLocalContentChanges(t *testing.T) {
	root, f, drive, target := fixture(t)
	ctx := context.Background()
	changed, err := Sync(ctx, root, target, "account", drive)
	if err != nil {
		t.Fatal(err)
	}
	if len(changed) != 1 || changed[0] != notePath {
		t.Fatalf("first import changes = %v", changed)
	}
	f.put("note", "a.md", "text/markdown", "notes", "remote edit", "2")
	changed, err = Sync(ctx, root, target, "account", drive)
	if err != nil || len(changed) != 1 || changed[0] != notePath {
		t.Fatalf("remote edit changes = %v, %v", changed, err)
	}
	writeLocal(t, root, notePath, "local edit")
	changed, err = Sync(ctx, root, target, "account", drive)
	if err != nil || len(changed) != 0 {
		t.Fatalf("local upload should not reload: %v, %v", changed, err)
	}
}

func TestFirstImportRetriesTransientError(t *testing.T) {
	skipRetryWait(t)
	root, f, drive, target := fixture(t)
	f.failures = 2
	changed, err := Sync(context.Background(), root, target, "account", drive)
	if err != nil || len(changed) != 1 || changed[0] != notePath {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	expectLocal(t, root, notePath, "first")
	if f.failures != 0 {
		t.Fatalf("unused failures: %d", f.failures)
	}
}

func TestAddRefusesOverlappingFolders(t *testing.T) {
	_, f, drive, _ := fixture(t)
	ctx := context.Background()
	f.put("solo", "Solo", folderMIME, "", "", "1")
	root := t.TempDir()
	add := func(name, id string) error {
		return Add(ctx, root, name, "https://drive.google.com/drive/folders/"+id, "account", drive)
	}
	if err := add("child", "agents"); err != nil {
		t.Fatal(err)
	}
	for _, id := range []string{"agents", "root", "notes"} {
		var overlap *OverlapError
		if err := add("other-"+id, id); !errors.As(err, &overlap) {
			t.Fatalf("%s was accepted or failed differently: %v", id, err)
		}
	}
	if err := add("separate", "solo"); err != nil {
		t.Fatalf("a separate folder must be allowed: %v", err)
	}
	targets, err := List(root)
	if err != nil || len(targets) != 2 {
		t.Fatalf("targets = %+v, %v", targets, err)
	}
}

func TestDocsFlattenedFrontMatterIsNotApplied(t *testing.T) {
	root, f, drive, target := fixture(t)
	ctx := context.Background()
	good := "---\ndoc_id: note-1\ntitle: a\n---\nbody\n"
	f.put("note", "a.md", "text/markdown", "notes", good, "1")
	if _, err := Sync(ctx, root, target, "account", drive); err != nil {
		t.Fatal(err)
	}
	f.put("note", "a.md", "text/markdown", "notes", "--- doc_id: note-1 title: a --- body\nline from Docs\n", "2")
	changed, err := Sync(ctx, root, target, "account", drive)
	if err != nil || len(changed) != 0 {
		t.Fatalf("changed=%v err=%v", changed, err)
	}
	expectLocal(t, root, notePath, good)
	targets, err := List(root)
	if err != nil || targets[0].Conflicts != 1 || len(targets[0].ConflictFiles) != 1 || f.writes != 0 {
		t.Fatalf("not flagged: %+v, %v", targets, err)
	}
	archive := filepath.Join(configDir, "conflicts", "team", canonical.Hash([]byte("agents/KT-0004/notes/a.md")), canonical.Hash([]byte("--- doc_id: note-1 title: a --- body\nline from Docs\n")), "a.md")
	expectLocal(t, root, archive, "--- doc_id: note-1 title: a --- body\nline from Docs\n")

	healthy := "---\ndoc_id: note-1\ntitle: a\n---\nbody\nfrom Drive\n"
	f.put("note", "a.md", "text/markdown", "notes", healthy, "3")
	if _, err := Sync(ctx, root, targets[0], "account", drive); err != nil {
		t.Fatal(err)
	}
	expectLocal(t, root, notePath, healthy)
	if targets, _ = List(root); targets[0].Conflicts != 0 {
		t.Fatalf("flag stayed after a healthy edit: %+v", targets)
	}
}

func TestOverlapIgnoresOtherAccounts(t *testing.T) {
	_, _, drive, _ := fixture(t)
	ctx := context.Background()
	root := t.TempDir()
	if err := Add(ctx, root, "old", "https://drive.google.com/drive/folders/agents", "first", drive); err != nil {
		t.Fatal(err)
	}
	if err := Add(ctx, root, "new", "https://drive.google.com/drive/folders/root", "second", drive); err != nil {
		t.Fatalf("a folder of another account must not block adding: %v", err)
	}
}

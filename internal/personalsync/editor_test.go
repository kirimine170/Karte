package personalsync

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func (f syncFixture) editor() *Service {
	return &Service{session: map[string]connection{credentialTarget(f.dir): f.c.connection}}
}

func TestEditorRoundTrip(t *testing.T) {
	f := setup(t)
	s := f.editor()
	if notes, err := s.EditorNotes(f.dir); err != nil || len(notes) != 0 {
		t.Fatalf("before sync: %+v, %v", notes, err)
	}
	original := note{Title: "引用符 \" と / を含む題名", Body: "# 本文\n"}
	f.put("doc", original)
	initial := f.sync(t)
	local := filepath.Join(f.notes, initial.Docs["doc"].Path)
	before := readFile(t, local)
	notes, err := s.EditorNotes(f.dir)
	if err != nil || len(notes) != 1 || notes[0].Title != original.Title || notes[0].Body != original.Body {
		t.Fatalf("list: %+v, %v", notes, err)
	}
	path := notes[0].Path
	if !strings.HasPrefix(path, EditorPrefix) || !strings.HasSuffix(path, ".md") || strings.Contains(path, "引用符") {
		t.Fatal("expected an opaque Markdown path")
	}
	body, err := s.LoadBody(f.dir, path)
	if err != nil || body != original.Body || string(readFile(t, local)) != string(before) {
		t.Fatalf("open modified the file or exposed the title header: %q, %v", body, err)
	}
	next := "---\ntitle: 本文の一部\n---\n\n更新\n"
	if err := s.SaveBody(f.dir, path, body, next); err != nil {
		t.Fatal(err)
	}
	if f.docs["doc"].Body != body {
		t.Fatal("saving sent a remote update")
	}
	if err := s.SaveBody(f.dir, path, body, "stale"); err == nil {
		t.Fatal("accepted stale edit")
	}
	if err := s.SaveBody(f.dir, path, next, strings.Repeat("🌕", 100001)); err == nil {
		t.Fatal("accepted an oversized body")
	}
	if _, err := os.Stat(filepath.Join(f.dir, "content")); !os.IsNotExist(err) {
		t.Fatal("created a second copy in content")
	}
	result := f.sync(t).Last
	if result.Pushed != 1 || result.RemoteDeleted != 0 || f.docs["doc"].note != (note{original.Title, next}) {
		t.Fatalf("round trip: %+v", result)
	}
	f.put("doc", note{"別のタイトル", "remote"})
	f.sync(t)
	if err := s.SaveBody(f.dir, path, next, "stale"); err == nil {
		t.Fatal("overwrote a fresh pull")
	}
	if body, err := s.LoadBody(f.dir, path); err != nil || body != "remote" {
		t.Fatalf("reload: %q, %v", body, err)
	}
}

func TestEditorAccountAndFileBoundaries(t *testing.T) {
	f := setup(t)
	s := f.editor()
	f.put("doc", note{"Title", "personal"})
	state := f.sync(t)
	local := filepath.Join(f.notes, state.Docs["doc"].Path)
	writeFile(t, filepath.Join(f.notes, "untracked.md"), []byte("local only"))
	notes, err := s.EditorNotes(f.dir)
	if err != nil || len(notes) != 1 {
		t.Fatalf("list: %+v, %v", notes, err)
	}
	path := notes[0].Path
	reject := func(path string) {
		t.Helper()
		if _, err := s.LoadBody(f.dir, path); err == nil {
			t.Fatalf("read %s", path)
		}
		if err := s.SaveBody(f.dir, path, "personal", "changed"); err == nil {
			t.Fatalf("wrote %s", path)
		}
	}
	for _, p := range []string{"content/test.md", EditorPrefix + "../state.json", EditorPrefix + "notes/untracked.md", EditorPrefix + "conflicts/note.md", path + "/../x.md"} {
		reject(p)
	}
	target := credentialTarget(f.dir)
	// Different servers can assign the same handle and the same document ID.
	other := setup(t)
	other.put("doc", note{"Other", "different body"})
	if err := synchronize(t.Context(), f.dir, other.c); err != nil {
		t.Fatal(err)
	}
	s.session[target] = other.c.connection
	if found, err := s.EditorNotes(f.dir); err != nil || len(found) != 1 || found[0].Body != "different body" || found[0].Path == path {
		t.Fatalf("wrong account: %+v, %v", found, err)
	}
	reject(path)
	s.session[target] = connection{}
	reject(path)
	if notes, err := s.EditorNotes(f.dir); err != nil || len(notes) != 0 {
		t.Fatal("listed disconnected account")
	}
	s.session[target] = f.c.connection
	backup := local + ".backup"
	if err := os.Rename(local, backup); err != nil {
		t.Fatal(err)
	}
	reject(path)
	if err := os.Symlink(backup, local); err != nil {
		t.Skip("symlinks unavailable")
	}
	reject(path)
	if notes, err := s.EditorNotes(f.dir); err != nil || len(notes) != 0 {
		t.Fatal("listed a symlink")
	}
	if string(readFile(t, backup)) != string(markdown(f.docs["doc"].note)) {
		t.Fatal("changed symlink target")
	}
}

package files

import (
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"karte/internal/canonical"
	"karte/internal/ephyoutbox"
	"karte/internal/inbox"
)

func TestSaveInboxMessage(t *testing.T) {
	s := testService(t)
	const source = "content/staging/note.txt"
	const attachment = "attachment contents"
	writeFixture(t, s.DataDir, source, attachment)
	sender := inbox.Sender{ID: "agent:sender", Type: "agent"}
	proposal := ephyoutbox.Proposal{
		CandidateID: "message-to-edit", Sensitivity: "internal", CreatedAt: "2026-12-03T00:00:00Z",
		ProposedBody: "Original body\n\nruntime_record: example\n",
		SourceRefs: []ephyoutbox.SourceRef{{
			Type: "file", Reference: source, SHA256: canonical.Hash([]byte(attachment)),
		}},
	}
	var id, path, before string
	if err := canonical.WithWriter(s.DataDir, func(w *canonical.Writer) error {
		var err error
		id, path, before, err = inbox.Receive(w, proposal, sender, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}
	store := inbox.Store{Root: s.DataDir}
	original, err := store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	if refs, _ := original.Metadata["attachments"].([]any); len(refs) != 1 {
		t.Fatalf("received attachments = %#v", refs)
	}
	loaded, err := s.LoadFile(path)
	if err != nil || !strings.Contains(loaded, proposal.ProposedBody) {
		t.Fatalf("LoadFile = %q, %v", loaded, err)
	}

	const edited = "Edited body\n\nruntime_record: example\n"
	// The editor may save a body after the user removes its frontmatter.
	fault := errors.New("cannot write history")
	if err := s.SaveFile(path, edited, nil, func(target string) error {
		if target != filepath.FromSlash(path) {
			return fault
		}
		return nil
	}); !errors.Is(err, fault) {
		t.Fatalf("SaveFile with history failure = %v", err)
	}
	if content, err := s.LoadFile(path); err != nil || content != loaded {
		t.Fatalf("after history failure = %q, %v", content, err)
	}

	if err := s.SaveFile(path, edited, []string{source}, nil); err != nil {
		t.Fatal(err)
	}
	saved, err := s.LoadFile(path)
	if err != nil || !strings.HasSuffix(saved, edited) {
		t.Fatalf("LoadFile after edit = %q, %v", saved, err)
	}
	if err := s.SaveFile(path, saved, nil, nil); err != nil {
		t.Fatal(err)
	}
	item, err := store.Read(id)
	if err != nil {
		t.Fatal(err)
	}
	if item.Body != edited || item.From != sender || !reflect.DeepEqual(item.Metadata, original.Metadata) {
		t.Fatalf("edited item = %+v", item)
	}
	if len(item.Events) != 2 || item.Events[1].Type != "edited" ||
		item.Events[1].Before != before || item.Events[1].After != canonical.Hash([]byte(saved)) {
		t.Fatalf("history = %+v", item.Events)
	}
	if err := canonical.WithWriter(s.DataDir, func(w *canonical.Writer) error {
		retryID, retryPath, receiptHash, err := inbox.Receive(w, proposal, sender, nil)
		if err == nil && (retryID != id || retryPath != path || receiptHash != before) {
			t.Errorf("retry = %s, %s, %s", retryID, retryPath, receiptHash)
		}
		return err
	}); err != nil {
		t.Fatal(err)
	}
}

func TestSaveRejectsOtherInboxPaths(t *testing.T) {
	s := testService(t)
	const item = "content/inbox/2026-12/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/"
	for _, path := range []string{item + "notes.md", item + "files/message.md", ".mdsys/inbox/events/sample.jsonl"} {
		writeFixture(t, s.DataDir, path, "original")
		if err := s.SaveFile(path, "changed", nil, nil); err == nil {
			t.Errorf("SaveFile accepted %s", path)
		}
		if data, err := os.ReadFile(filepath.Join(s.DataDir, path)); err != nil || string(data) != "original" {
			t.Errorf("%s = %q, %v", path, data, err)
		}
	}
	if err := s.SaveFile(item+"message.md", "new", nil, nil); !os.IsNotExist(err) {
		t.Errorf("SaveFile for missing message = %v", err)
	}
}

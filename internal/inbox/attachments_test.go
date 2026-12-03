package inbox

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"karte/internal/canonical"
	"karte/internal/ephyoutbox"
)

func receiveProposal(t *testing.T, root string, refs []ephyoutbox.SourceRef) (string, string, error) {
	t.Helper()
	var id, path string
	err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		var err error
		id, path, _, err = Receive(w, ephyoutbox.Proposal{
			CandidateID:  "attach-" + t.Name(),
			ProposedBody: "本文",
			Sensitivity:  "internal",
			CreatedAt:    time.Date(2026, 12, 3, 0, 0, 0, 0, time.UTC).Format(time.RFC3339),
			SourceRefs:   refs,
		}, Sender{ID: "ephy", Type: "agent"}, nil)
		return err
	})
	return id, path, err
}

func TestImportCopiesWorkspaceAttachment(t *testing.T) {
	root := t.TempDir()
	source := "content/staging/photo.png"
	raw := []byte("png-bytes")
	if err := os.MkdirAll(filepath.Join(root, "content/staging"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, source), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	digest := canonical.Hash(raw)
	_, message, err := receiveProposal(t, root, []ephyoutbox.SourceRef{{
		Type: "file", Reference: source, SHA256: digest, MediaType: "image/png",
	}})
	if err != nil {
		t.Fatal(err)
	}
	dest := strings.TrimSuffix(message, "/message.md") + "/files/" + digest[:12] + "-photo.png"
	got, err := os.ReadFile(filepath.Join(root, dest))
	if err != nil {
		t.Fatal(err)
	}
	if string(got) != string(raw) {
		t.Fatal("imported bytes differ")
	}
	item, err := (Store{Root: root}).Read(canonical.Hash([]byte("attach-" + t.Name())))
	if err != nil {
		t.Fatal(err)
	}
	list, _ := item.Metadata["attachments"].([]any)
	if len(list) != 1 {
		t.Fatalf("attachments: %#v", item.Metadata["attachments"])
	}
}

func TestImportLeavesRemoteAndMissingSources(t *testing.T) {
	root := t.TempDir()
	_, message, err := receiveProposal(t, root, []ephyoutbox.SourceRef{
		{Type: "url", Reference: "https://example.com/a.pdf", SHA256: strings.Repeat("ab", 32)},
		{Type: "file", Reference: "content/missing.bin", SHA256: strings.Repeat("cd", 32)},
		{Type: "file", Reference: "../secret.bin"},
	})
	if err != nil {
		t.Fatal(err)
	}
	files := filepath.Join(root, strings.TrimSuffix(message, "/message.md"), "files")
	if entries, err := os.ReadDir(files); !os.IsNotExist(err) && len(entries) != 0 {
		t.Fatalf("imported unexpected files: %v %v", entries, err)
	}
}

func TestImportRejectsHashMismatch(t *testing.T) {
	root := t.TempDir()
	source := "content/staging/note.txt"
	if err := os.MkdirAll(filepath.Join(root, "content/staging"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, source), []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, _, err := receiveProposal(t, root, []ephyoutbox.SourceRef{{
		Type: "file", Reference: source, SHA256: strings.Repeat("00", 32),
	}})
	if err == nil {
		t.Fatal("expected hash mismatch")
	}
}

func TestImportTruncatesLongUnicodeNames(t *testing.T) {
	root := t.TempDir()
	long := strings.Repeat("あ", 81) + ".png"
	source := "content/staging/" + long
	if err := os.MkdirAll(filepath.Join(root, "content/staging"), 0o700); err != nil {
		t.Fatal(err)
	}
	raw := []byte("png-bytes")
	if err := os.WriteFile(filepath.Join(root, source), raw, 0o600); err != nil {
		t.Fatal(err)
	}
	_, message, err := receiveProposal(t, root, []ephyoutbox.SourceRef{{
		Type: "file", Reference: source, SHA256: canonical.Hash(raw), MediaType: "image/png",
	}})
	if err != nil {
		t.Fatal(err)
	}
	dir := filepath.Join(root, strings.TrimSuffix(message, "/message.md"), "files")
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 1 {
		t.Fatalf("entries: %v %v", entries, err)
	}
	name := entries[0].Name()
	if len(name) > 255 {
		t.Fatalf("filename is %d bytes", len(name))
	}
	if !strings.HasPrefix(name, canonical.Hash(raw)[:12]+"-") {
		t.Fatalf("name: %q", name)
	}
}

func TestImportIgnoresWorkspaceFileForExperimentEvidence(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("workspace-readme"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, message, err := receiveProposal(t, root, []ephyoutbox.SourceRef{{
		Type: "experiment-evidence", Reference: "README.md", SHA256: strings.Repeat("ab", 32),
	}})
	if err != nil {
		t.Fatal(err)
	}
	files := filepath.Join(root, strings.TrimSuffix(message, "/message.md"), "files")
	if entries, err := os.ReadDir(files); !os.IsNotExist(err) && len(entries) != 0 {
		t.Fatalf("imported workspace README: %v %v", entries, err)
	}
}

func TestImportCopiesExperimentEvidenceFromCandidateDir(t *testing.T) {
	root := t.TempDir()
	if err := os.WriteFile(filepath.Join(root, "README.md"), []byte("workspace-readme"), 0o600); err != nil {
		t.Fatal(err)
	}
	evidence := []byte("experiment-readme")
	digest := canonical.Hash(evidence)
	dir := filepath.Join(root, ".mdsys/ephy/experiments", "attach-"+t.Name())
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "README.md"), evidence, 0o600); err != nil {
		t.Fatal(err)
	}
	_, message, err := receiveProposal(t, root, []ephyoutbox.SourceRef{{
		Type: "experiment-evidence", Reference: "README.md", SHA256: digest,
	}})
	if err != nil {
		t.Fatal(err)
	}
	dest := filepath.Join(root, strings.TrimSuffix(message, "/message.md"), "files", digest[:12]+"-README.md")
	got, err := os.ReadFile(dest)
	if err != nil || string(got) != string(evidence) {
		t.Fatalf("evidence import: %s %v", got, err)
	}
}

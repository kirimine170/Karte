package inbox

import (
	"os"
	"path/filepath"
	"testing"

	"karte/internal/canonical"
	"karte/internal/ephyoutbox"
	fm "karte/internal/frontmatter"
)

func mustFormat(t *testing.T, fields map[string]any, body string) string {
	t.Helper()
	doc, err := fm.FormatDocument(fields, body)
	if err != nil {
		t.Fatal(err)
	}
	return doc
}

func TestReceiveAndSaveUseSharedFormatter(t *testing.T) {
	root := t.TempDir()
	proposal := ephyoutbox.Proposal{
		CandidateID: "formatter-message", Sensitivity: "internal", CreatedAt: "2026-12-03T00:00:00Z",
		ProposedFrontmatter: map[string]any{"title": "受信箱のひな型", "tags": []any{"template"}},
		ProposedBody:        "最初の本文\n",
	}
	sender := Sender{ID: "agent:devroom", Type: "agent"}
	var path string
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		var err error
		_, path, _, err = Receive(w, proposal, sender, nil)
		return err
	}); err != nil {
		t.Fatal(err)
	}

	raw, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(path)))
	if err != nil {
		t.Fatal(err)
	}
	parsed, body := fm.ParseFrontMatter(string(raw))
	if parsed == nil {
		t.Fatalf("received message missing frontmatter: %s", raw)
	}
	fields := map[string]any{"title": parsed.Title, "tags": parsed.Tags, "theme": parsed.Theme,
		"doc_id": parsed.DocID, "printout": parsed.Printout, "marp": parsed.Marp}
	for key, value := range parsed.Raw {
		fields[key] = value
	}
	formatted := mustFormat(t, fields, body)
	if string(raw) != formatted {
		t.Fatalf("Receive did not use the shared formatter:\n%s\nwant\n%s", raw, formatted)
	}

	edited := mustFormat(t, fields, "直した本文\n")
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		return SaveMessage(w, path, edited)
	}); err != nil {
		t.Fatal(err)
	}
	saved, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(path)))
	if err != nil {
		t.Fatal(err)
	}
	if string(saved) != edited {
		t.Fatalf("SaveMessage did not keep formatted output:\n%s\nwant\n%s", saved, edited)
	}
	again, body := fm.ParseFrontMatter(string(saved))
	if again == nil {
		t.Fatal("saved message should parse")
	}
	againFields := map[string]any{"title": again.Title, "tags": again.Tags, "theme": again.Theme,
		"doc_id": again.DocID, "printout": again.Printout, "marp": again.Marp}
	for key, value := range again.Raw {
		againFields[key] = value
	}
	if second := mustFormat(t, againFields, body); second != string(saved) {
		t.Fatalf("second format changed the document:\n%s\nwant\n%s", second, saved)
	}
}

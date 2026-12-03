package frontmatter

import (
	"strings"
	"testing"
)

func mustFormatFields(t *testing.T, fields map[string]any) string {
	t.Helper()
	header, err := FormatFields(fields)
	if err != nil {
		t.Fatal(err)
	}
	return header
}

func mustFormatDocument(t *testing.T, fields map[string]any, body string) string {
	t.Helper()
	doc, err := FormatDocument(fields, body)
	if err != nil {
		t.Fatal(err)
	}
	return doc
}

func TestParseFrontMatterPrintout(t *testing.T) {
	content := "---\nprintout: a4\ntitle: test\n---\nhello"
	fm, body := ParseFrontMatter(content)
	if fm == nil {
		t.Fatal("frontmatter should parse")
	}
	if fm.Printout != "A4" {
		t.Fatalf("printout should normalize to A4, got %q", fm.Printout)
	}
	if strings.TrimSpace(body) != "hello" {
		t.Fatalf("unexpected body: %q", body)
	}
}

func TestFormatFrontMatterPrintout(t *testing.T) {
	fm := &FrontMatter{Title: "doc", Printout: "b5"}
	out := FormatFrontMatter(fm)
	if !strings.Contains(out, `printout: "B5"`) {
		t.Fatalf("formatted frontmatter missing normalized printout: %s", out)
	}
}

func TestNormalizePrintoutFallback(t *testing.T) {
	if got := NormalizePrintout("unknown-size"); got != "infinite" {
		t.Fatalf("expected infinite fallback, got %q", got)
	}
}

func TestParseAndFormatFrontMatterPreservesYAMLListTags(t *testing.T) {
	content := "---\ntitle: Ephy proposal\ntags:\n  - e2e\n  - karte-integration\n  - e2e\n---\nbody\n"
	parsed, body := ParseFrontMatter(content)
	if parsed == nil {
		t.Fatal("frontmatter should parse")
	}
	if parsed.Tags != "e2e,karte-integration,e2e" {
		t.Fatalf("unexpected parsed tags: %q", parsed.Tags)
	}
	formatted := FormatFrontMatter(parsed)
	if !strings.Contains(formatted, `tags: "e2e, karte-integration"`) {
		t.Fatalf("formatted frontmatter lost YAML list tags: %s", formatted)
	}
	if strings.TrimSpace(body) != "body" {
		t.Fatalf("unexpected body: %q", body)
	}
}

func TestParseFrontMatterAllowsEmptyTags(t *testing.T) {
	content := "---\ndoc_id: doc:empty-tags\ntags:\n---\nbody\n"
	parsed, body := ParseFrontMatter(content)
	if parsed == nil {
		t.Fatal("frontmatter with empty tags should parse")
	}
	if parsed.DocID != "doc:empty-tags" || parsed.Tags != "" {
		t.Fatalf("frontmatter metadata changed: %#v", parsed)
	}
	if strings.TrimSpace(body) != "body" {
		t.Fatalf("unexpected body: %q", body)
	}
}

func TestFormatFrontMatterSortsRemainingKeys(t *testing.T) {
	fm := &FrontMatter{
		Title: "Z first in source",
		Tags:  "b, a",
		DocID: "doc:1",
		Raw:   map[string]any{"zeta": "last", "alpha": "first", "kind": "note"},
	}
	want := "---\n" +
		"title: \"Z first in source\"\n" +
		"tags: \"b, a\"\n" +
		"doc_id: \"doc:1\"\n" +
		"printout: \"infinite\"\n" +
		"alpha: \"first\"\n" +
		"kind: \"note\"\n" +
		"zeta: \"last\"\n" +
		"---\n"
	if got := FormatFrontMatter(fm); got != want {
		t.Fatalf("FormatFrontMatter =\n%s\nwant\n%s", got, want)
	}
}

func TestFormatFrontMatterIsStableAcrossSaves(t *testing.T) {
	first := mustFormatFields(t, map[string]any{
		"kind": "note", "project": "agents", "zeta": "last", "alpha": "first",
		"title": "安定した保存", "tags": []string{"one", "two", "one"},
		"doc_id": "note-KT-0004:stable", "theme": "default", "marp": true,
		"author":     `she said "hi"`,
		"provenance": map[string]any{"type": "canonical", "actor": "agent:dev"},
	})
	parsed, body := ParseFrontMatter(first + "本文\n")
	if parsed == nil {
		t.Fatal("formatted frontmatter should parse")
	}
	second := FormatFrontMatter(parsed)
	if first != second {
		t.Fatalf("second save changed frontmatter:\nfirst:\n%s\nsecond:\n%s", first, second)
	}
	if mustFormatDocument(t, map[string]any{
		"kind": "note", "project": "agents", "zeta": "last", "alpha": "first",
		"title": "安定した保存", "tags": "one, two",
		"doc_id": "note-KT-0004:stable", "theme": "default", "marp": true,
		"author":     `she said "hi"`,
		"provenance": map[string]any{"actor": "agent:dev", "type": "canonical"},
	}, "本文\n") != first+"本文\n" {
		t.Fatal("FormatDocument should match FormatFields plus body")
	}
	if !strings.Contains(first, "marp: true") || !strings.Contains(second+body, "本文") {
		t.Fatalf("unexpected formatted document:\n%s", first)
	}
}

func TestFormatFieldsMatchesKnownDocumentShape(t *testing.T) {
	got := mustFormatDocument(t, map[string]any{
		"actor": "agent:dev", "author": "開発室", "author_id": "KT-0004",
		"created_at": "2026-12-03T06:00:00Z", "doc_id": "note-KT-0004:example",
		"kind": "note", "project": "agents",
		"provenance":    map[string]any{"actor": "agent:dev", "type": "canonical"},
		"self_declared": true, "sensitivity": "internal",
		"tags": []string{"inbox", "template"}, "title": "テンプレート",
		"updated_at": "2026-12-03T07:00:00Z",
	}, "本文です．\n")
	want := "---\n" +
		"title: \"テンプレート\"\n" +
		"tags: \"inbox, template\"\n" +
		"doc_id: \"note-KT-0004:example\"\n" +
		"printout: \"infinite\"\n" +
		"actor: \"agent:dev\"\n" +
		"author: \"開発室\"\n" +
		"author_id: \"KT-0004\"\n" +
		"created_at: \"2026-12-03T06:00:00Z\"\n" +
		"kind: \"note\"\n" +
		"project: \"agents\"\n" +
		"provenance:\n" +
		"    actor: agent:dev\n" +
		"    type: canonical\n" +
		"self_declared: true\n" +
		"sensitivity: \"internal\"\n" +
		"updated_at: \"2026-12-03T07:00:00Z\"\n" +
		"---\n" +
		"本文です．\n"
	if got != want {
		t.Fatalf("FormatDocument =\n%s\nwant\n%s", got, want)
	}
}

func TestFormatFrontMatterEscapesQuotesNewlinesAndBackslashes(t *testing.T) {
	title := "[list] foo:\"bar\"\n---\n次の行"
	doc := mustFormatDocument(t, map[string]any{
		"title": title, "doc_id": "doc:quote",
		"author": `author:"quote" # 'alias' \n`,
		"tags":   []string{`foo:"bar"`, `[list] \n`},
	}, "body\n")
	parsed, body := ParseFrontMatter(doc)
	if parsed == nil {
		t.Fatalf("formatted frontmatter should parse:\n%s", doc)
	}
	if parsed.Title != title {
		t.Fatalf("title = %q, want %q\n%s", parsed.Title, title, doc)
	}
	if got := parsed.Raw["author"]; got != `author:"quote" # 'alias' \n` {
		t.Fatalf("author = %#v\n%s", got, doc)
	}
	if want := []string{`foo:"bar"`, `[list] \n`}; !equalTags(NormalizeTags(parsed.Tags), want) {
		t.Fatalf("tags = %q, want %v\n%s", parsed.Tags, want, doc)
	}
	if body != "body\n" {
		t.Fatalf("body = %q", body)
	}
	if second := FormatFrontMatter(parsed); second != mustFormatFields(t, map[string]any{
		"title": title, "doc_id": "doc:quote", "printout": parsed.Printout,
		"author": parsed.Raw["author"], "tags": parsed.Tags,
	}) {
		t.Fatal("escaped frontmatter should be stable")
	}
}

func equalTags(got, want []string) bool {
	if len(got) != len(want) {
		return false
	}
	for i := range got {
		if got[i] != want[i] {
			return false
		}
	}
	return true
}

func TestFormatFieldsRejectsInvalidTagsWithoutDroppingDocID(t *testing.T) {
	fields := map[string]any{
		"title": "keep me", "doc_id": "incoming-keep", "tags": 123,
		"from": map[string]any{"id": "agent:dev"},
	}
	got, err := FormatFields(fields)
	if err == nil {
		t.Fatalf("invalid tags should fail, got:\n%s", got)
	}
	if got != "" {
		t.Fatalf("invalid frontmatter should not be written: %q", got)
	}
	fields["tags"] = []any{123}
	if _, err := FormatDocument(fields, "body\n"); err == nil {
		t.Fatal("non-string tag list should fail")
	}
}

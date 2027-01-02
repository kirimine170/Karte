package media

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"karte/internal/board"
	"karte/internal/preview"
)

func TestRenameImagePreviewReferences(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	const notePath = "content/sub/note.md"
	const old = "data/image/写真 (1).webp"
	const name = "次の 写真(2).webp"
	putMedia(t, s, old, "image")
	p := preview.Service{DataDir: s.DataDir}
	refs := []string{
		`<img src="data\image\写真 (1).webp?x=1&amp;y=2#part">`,
		`<img src='..%5C..%5Cdata%5Cimage%5C写真%20%281%29.webp'>`,
		`<img
    alt="one"
    src="data%2Fimage%2F写真%20%281%29.webp">`,
		`![photo](<data/image/写真 (1).webp>)`,
		`![photo [nested]](
  ../../data/image/写真%20(1).webp)`,
		`![photo][ref]

[ref]: /image/data/image/写真%20%281%29.webp`,
		"![photo][next]\r\n\r\n[next]:\r\n  <data/image/写真 (1).webp> \"Title\"",
	}
	blocks := []string{
		"`<img src=\"data/image/写真%20%281%29.webp\">`",
		"`first line\n<img src=\"data/image/写真%20%281%29.webp\">`",
		"```md\n[ref]:\n  <data/image/写真 (1).webp>\n```",
		"    [ref]:\n    <data/image/写真 (1).webp>",
		"> ~~~html\n> <img src=\"data/image/写真%20%281%29.webp\">\n> ~~~",
		"    <img src=\"data/image/写真%20%281%29.webp\">",
	}
	note := strings.Join(append(refs, blocks...), "\n\n")
	putMedia(t, s, notePath, note)
	assertPreview := func(content, expected string) {
		t.Helper()
		url, err := s.GetImageFileURL(expected)
		if err != nil {
			t.Fatal(err)
		}
		for _, ref := range strings.Split(content, "\n\n") {
			if strings.HasPrefix(ref, "![photo][ref]") {
				continue
			}
			if strings.HasPrefix(ref, "[ref]:") {
				ref = "![photo][ref]\n\n" + ref
			}
			rendered, err := p.Render(notePath, ref)
			if err != nil || !strings.Contains(rendered, url) {
				t.Errorf("preview of %q = %q, %v; want %q", ref, rendered, err, url)
			}
		}
	}
	assertPreview(strings.Join(refs, "\n\n"), old)
	renamed, err := s.RenameImageFile(old, name)
	if err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(s.DataDir, notePath))
	if err != nil {
		t.Fatal(err)
	}
	content := string(data)
	blockSuffix := "\n\n" + strings.Join(blocks, "\n\n")
	if !strings.HasSuffix(content, blockSuffix) {
		t.Fatalf("code was changed: %s", content)
	}
	assertPreview(strings.TrimSuffix(content, blockSuffix), renamed)
	if !strings.Contains(content, "?x=1&amp;y=2#part") {
		t.Fatalf("query or fragment changed: %s", content)
	}
}

func TestRenameIndentedCsvImports(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	putMedia(t, s, "data/csv/table.csv", "value\n")
	visible := "Paragraph\r\n\r\n    @import table.csv\r\n    @import(type=\"csv\", path=\"data/csv/table.csv\")\r\n\u00a0@IMPORT\u00a0table.csv\r\n"
	protected := "\r\n```md\r\n    @import table.csv\r\n```\r\n\r\n~~~\r\n@import table.csv\r\n~~~\r\n"
	putMedia(t, s, "content/note.md", visible+protected)

	if _, err := s.RenameCsvFile("table.csv", "next.csv"); err != nil {
		t.Fatal(err)
	}
	want := "Paragraph\r\n\r\n    @import data/csv/next.csv\r\n    @import(type=\"csv\", path=\"data/csv/next.csv\")\r\n\u00a0@import data/csv/next.csv\r\n"
	checkMedia(t, s, "content/note.md", want+protected)
}

func TestRenameBoardImageSource(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	const notePath = "content/research.board.md"
	const old = "data/image/photo.webp"
	const next = "data/image/写真 #1.webp"
	putMedia(t, s, old, "image")
	example := "```yaml\nsource: " + old + "\n```"
	doc := &board.Document{
		Cards: []board.Card{
			{ID: "one", Type: "resource", Source: old, Body: example, Tags: []string{"a", "b"}},
			{ID: "two", Type: "resource", Source: old},
			{ID: "three", Type: "resource", Source: "https://example.org/" + old},
		},
		Notes: example,
	}
	raw, err := board.Serialize(doc)
	if err != nil {
		t.Fatal(err)
	}
	raw = strings.ReplaceAll(raw, "\n", "\r\n")
	putMedia(t, s, notePath, raw)
	putMedia(t, s, "content/example.md", raw)
	if _, err := s.RenameImageFile(old, filepath.Base(next)); err != nil {
		t.Fatal(err)
	}
	saved, err := os.ReadFile(filepath.Join(s.DataDir, notePath))
	if err != nil {
		t.Fatal(err)
	}
	parsed, err := board.Parse(notePath, string(saved))
	if err != nil {
		t.Fatal(err)
	}
	if parsed.Cards[0].Source != next || parsed.Cards[1].Source != next ||
		parsed.Cards[2].Source != doc.Cards[2].Source || parsed.Cards[0].Body != example || parsed.Notes != strings.ReplaceAll(example, "\n", "\r\n") {
		t.Fatalf("unexpected board after rename: %+v", parsed)
	}
	want := strings.Replace(raw, "\r\nsource: "+old+"\r\n", "\r\nsource: '"+next+"'\r\n", 2)
	checkMedia(t, s, notePath, want)
	checkMedia(t, s, "content/example.md", raw)
	checkMedia(t, s, next, "image")
	if err := s.DeleteImageFile(next); err != nil {
		t.Fatal(err)
	}
	checkMedia(t, s, notePath, string(saved))
	checkMedia(t, s, ".trash/0/"+filepath.Base(next), "image")
}

func TestRenameChartCsvReference(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	const note = "content/chart.md"
	const old = "data/csv/table.csv"
	const next = "data/csv/next table.csv"
	putMedia(t, s, old, "x,y\n1,2\n2,3\n")
	putMedia(t, s, "table.csv", "x,y\n1,2\n")
	source := `@chart(type="line" path=./data/csv/table.csv x="x" y="y" title="data/csv/table.csv")`
	unchanged := "\n\n```md\n" + source + "\n```\n\n    " + source +
		"\n\n" + `@chart(type="line" path="table.csv" x="x" y="y")` + "\n"
	putMedia(t, s, note, source+unchanged)
	p := preview.Service{DataDir: s.DataDir}
	if _, err := p.Render(note, source+unchanged); err != nil {
		t.Fatal(err)
	}
	if _, err := s.RenameCsvFile(old, filepath.Base(next)); err != nil {
		t.Fatal(err)
	}
	// A missing chart CSV now leaves an inline message instead of failing the whole preview.
	if html, err := p.Render(note, source); err != nil || !strings.Contains(html, "karte-chart-error") || strings.Contains(html, "data-chart-type=") {
		t.Fatalf("old chart path still renders: %v", err)
	}
	want := strings.Replace(source, "./"+old, `"./`+next+`"`, 1) + unchanged
	checkMedia(t, s, note, want)
	if html, err := p.Render(note, want); err != nil || !strings.Contains(html, `data-chart-type="line"`) {
		t.Fatalf("chart preview failed: %v", err)
	}
}

func TestRenameFigureImageReference(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	const old = "data/image/photo.webp"
	const next = "data/image/next photo.webp"
	const note = "content/figure.md"
	putMedia(t, s, old, "image")
	source := `@figure(id="photo" src='data/image/photo.webp' caption="data/image/photo.webp")`
	code := "\n\n~~~md\n" + source + "\n~~~\n"
	putMedia(t, s, note, source+code)
	if _, err := s.RenameImageFile(old, filepath.Base(next)); err != nil {
		t.Fatal(err)
	}
	want := strings.Replace(source, old, next, 1) + code
	checkMedia(t, s, note, want)
	p := preview.Service{DataDir: s.DataDir}
	if html, err := p.Render(note, want); err != nil || !strings.Contains(html, `id="photo"`) {
		t.Fatalf("figure preview failed: %v", err)
	}
}

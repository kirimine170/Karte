package media

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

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

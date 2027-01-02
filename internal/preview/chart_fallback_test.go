package preview

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const sampleCSV = "month,venue,visitors\n1月,北千住,120\n2月,北千住,150\n1月,オンライン,80\n2月,オンライン,130\n"

const sampleNote = "---\ndoc_id: \"5582c4cb\"\nprintout: \"infinite\"\n---\n# 描画テスト\n\n" +
	"文中の数式: $E = mc^2$\n\n$$$\n\\int_0^1 x^2 \\, dx = \\frac{1}{3}\n$$$\n\n" +
	"```mermaid\nflowchart LR\n  A[ノートを書く] --> B{図や数式がある？}\n```\n\n" +
	"@chart(type=\"bar\" path=\"sales.csv\" x=\"month\" y=\"visitors\" series=\"venue\" title=\"月ごとの来場者\")\n\n" +
	"@chart(type=\"line\" path=\"sales.csv\" x=\"month\" y=\"visitors\" series=\"venue\" title=\"来場者の推移\")\n"

func writeSample(t *testing.T, csvDir string) string {
	t.Helper()
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "content"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, csvDir, "sales.csv"), []byte(sampleCSV), 0o644); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestPreviewFindsChartCSVNextToNote(t *testing.T) {
	dir := writeSample(t, "content")
	html, err := Service{DataDir: dir}.Render("content/render-test.md", sampleNote)
	if err != nil {
		t.Fatalf("preview failed: %v", err)
	}
	if !strings.Contains(html, "月ごとの来場者") || !strings.Contains(html, "<svg") {
		t.Fatalf("bar chart next to the note was not drawn")
	}
	if !strings.Contains(html, "data-mermaid") || !strings.Contains(html, "katex") {
		t.Fatalf("math or mermaid missing from preview")
	}
	if !strings.Contains(html, "<p class=\"karte-chart-error\">") || !strings.Contains(html, "1月") {
		t.Fatalf("failing line chart should become an inline message")
	}
}

func TestPreviewKeepsChartCSVAtDataRoot(t *testing.T) {
	dir := writeSample(t, ".")
	html, err := Service{DataDir: dir}.Render("content/render-test.md", sampleNote)
	if err != nil {
		t.Fatalf("preview failed: %v", err)
	}
	if !strings.Contains(html, "月ごとの来場者") {
		t.Fatalf("bar chart at the data root was not drawn")
	}
}

func TestPreviewWithoutChartsStillFailsOnRendererError(t *testing.T) {
	content := "@chart(type=\"bar\" path=\"missing.csv\" x=\"a\" y=\"b\")\n"
	dir := t.TempDir()
	html, err := Service{DataDir: dir}.Render("content/note.md", content)
	if err != nil {
		t.Fatalf("missing chart CSV should not fail the preview: %v", err)
	}
	if !strings.Contains(html, "karte-chart-error") {
		t.Fatalf("missing chart CSV should show an inline message")
	}
}

func TestChartDirectivesInCodeStayLiteral(t *testing.T) {
	content := "```\n@chart(type=\"line\" path=\"missing.csv\" x=\"month\" y=\"v\")\n```\n"
	replaced, changed := replaceFailingCharts(t.TempDir(), content)
	if changed || replaced != content {
		t.Fatalf("chart text inside a code fence was changed: %q", replaced)
	}
}

func TestFailedChartKeepsReferencesAndFollowingMarkdown(t *testing.T) {
	dir := t.TempDir()
	content := "See @ref(trend).\n\n@chart(type=\"line\" path=\"missing.csv\" x=\"x\" y=\"y\" id=\"trend\")\n## 次の見出し\n- 項目\n"
	html, err := Service{DataDir: dir}.Render("content/note.md", content)
	if err != nil {
		t.Fatalf("reference to a failed chart broke the preview: %v", err)
	}
	if !strings.Contains(html, "karte-chart-error") || !strings.Contains(html, "<h2") || !strings.Contains(html, "<li>") {
		t.Fatalf("failed chart message hid the following Markdown")
	}
}

func TestIndentedFenceMarkerDoesNotEndCodeBlock(t *testing.T) {
	dir := t.TempDir()
	if err := os.MkdirAll(filepath.Join(dir, "content"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "content", "sales.csv"), []byte(sampleCSV), 0o644); err != nil {
		t.Fatal(err)
	}
	content := "\x60\x60\x60\ncode\n    \x60\x60\x60\n@chart(type=\"bar\" path=\"sales.csv\" x=\"month\" y=\"visitors\")\n\x60\x60\x60\n"
	got := resolveChartPathsFromDocument(dir, "content/note.md", content)
	if got != content {
		t.Fatalf("chart example inside a code block was rewritten: %q", got)
	}
}

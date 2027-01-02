package preview

import (
	"regexp"
	"strings"
)

var legacyMermaid = regexp.MustCompile(`(?is)<script\s+src=["']https://cdn\.jsdelivr\.net/npm/mermaid/dist/mermaid\.min\.js["'][^>]*>\s*</script>(?:\s*<script>\s*mermaid\.initialize\(\{\s*startOnLoad:\s*true\s*\}\);\s*</script>)?`)
var legacyKaTeX = regexp.MustCompile(`(?is)<script\s+src=["']https://cdn\.jsdelivr\.net/npm/katex@latest/dist/katex\.min\.js["'][^>]*>\s*</script>|<link\s+rel=["']stylesheet["']\s+href=["']https://cdn\.jsdelivr\.net/npm/katex@latest/dist/katex\.min\.css["']\s*/?>`)

// UseBundledAssets removes the duplicate loaders from older Karte layouts.
func UseBundledAssets(document string) string {
	if strings.Contains(document, `id="karte-mermaid-bootstrap"`) {
		document = legacyMermaid.ReplaceAllString(document, "")
	}
	if strings.Contains(document, `id="karte-katex-bootstrap"`) {
		document = legacyKaTeX.ReplaceAllString(document, "")
	}
	return document
}

// UseDocumentTheme gives the desktop's explicit theme precedence over the OS setting.
// Match the bootstrap from the pinned renderer so custom layout scripts keep their behavior.
func UseDocumentTheme(document string) string {
	const start = `<script id="karte-mermaid-bootstrap">(function () {
  async function renderDiagrams() {
    const dark = `
	const theme = `<script id="karte-mermaid-bootstrap">(function () {
  const previewTheme = document.currentScript.getAttribute("data-preview-theme");
  async function renderDiagrams() {
    const theme = previewTheme || document.documentElement.dataset.theme;
    const dark = theme ? theme === "dark" : `
	return strings.Replace(document, start, theme, 1)
}

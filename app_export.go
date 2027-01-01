package main

import (
	"bytes"
	"context"
	_ "embed"
	"encoding/base64"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	fm "karte/internal/frontmatter"
	"karte/internal/printout"
	"karte/internal/runtimepath"

	karterenderer "github.com/kirimine170/KarteRenderer"
	"github.com/wailsapp/wails/v2/pkg/runtime"
	"golang.org/x/image/draw"
)

//go:embed frontend/src/printout/generated/pagination-runtime.js
var kartePrintoutPaginationRuntime string

var exportRendererHTMLPDF = karterenderer.ExportHTMLPDF

const maxImageSizeForPDF = 10 * 1024 * 1024 // 10MB
const maxImageWidthForPDF = 800             // PDF表示用に最大横幅800px（Previewで開く速度を改善）
const maxImageFileSizeForPDF = 300 * 1024   // 各画像の目標サイズ300KB

// ExportPreviewHTML renders the authorized canonical document into karte_data/export.
func (a *App) ExportPreviewHTML(relativePath string) (string, error) {
	html, err := a.renderAuthorizedDocumentForExport(relativePath)
	if err != nil {
		return "", err
	}
	exportDir := filepath.Join(a.dataDir, "export")
	if err := ensurePrivateExportDirectory(exportDir); err != nil {
		return "", fmt.Errorf("failed to create export dir: %v", err)
	}
	filename := fmt.Sprintf("preview-%s.html", time.Now().UTC().Format("20060102-150405.000000000"))
	fp := filepath.Join(exportDir, filename)
	if err := os.WriteFile(fp, []byte(html), 0600); err != nil {
		return "", fmt.Errorf("failed to write export file: %v", err)
	}
	a.logInfo(fmt.Sprintf("Exported preview HTML (%d bytes)", len(html)))
	return runtimepath.FileURL(fp)
}

// ExportPDF renders the authorized canonical document as PDF and returns its path.
func (a *App) ExportPDF(relativePath string) (pdfURL string, err error) {
	html, err := a.renderAuthorizedDocumentForExport(relativePath)
	if err != nil {
		return "", err
	}

	defer func() {
		if r := recover(); r != nil {
			a.logError("ExportPDF panic recovered")
			runtime.EventsEmit(a.ctx, "pdf-export-error", map[string]interface{}{
				"error": "pdf_export_failed",
			})
			err = fmt.Errorf("PDF export failed")
		}
	}()

	pdfPath, err := a.exportPDFInternal(html)
	if err != nil {
		a.logError("ExportPDF failed")
		runtime.EventsEmit(a.ctx, "pdf-export-error", map[string]interface{}{
			"error": "pdf_export_failed",
		})
		return "", fmt.Errorf("PDF export failed")
	}

	info, err := os.Stat(pdfPath)
	if err != nil {
		a.logError("ExportPDF output inspection failed")
		runtime.EventsEmit(a.ctx, "pdf-export-error", map[string]interface{}{
			"error": "pdf_export_failed",
		})
		return "", fmt.Errorf("PDF export failed")
	}

	a.logInfo(fmt.Sprintf("PDF exported (size: %d bytes)", info.Size()))
	url := strings.ReplaceAll(pdfPath, "\\", "/")
	runtime.EventsEmit(a.ctx, "pdf-export-completed", map[string]interface{}{
		"pdfPath": url,
		"size":    info.Size(),
	})

	if err := a.openPDFInViewer(pdfPath); err != nil {
		a.logError("PDF open failed")
		runtime.EventsEmit(a.ctx, "pdf-open-error", map[string]interface{}{
			"error": "pdf_open_failed",
		})
	}

	return url, nil
}

// exportPDFInternal performs the actual PDF export work
func (a *App) exportPDFInternal(html string) (string, error) {
	html = a.injectPDFRenderHelpers(html)
	printoutSpec := printout.ParseFromHTML(html)
	pageDOMCount := countPrintPageSections(html)
	a.logInfo(fmt.Sprintf("ExportPDF: resolved printout=%s (finite=%v, pageDOMCount=%d, htmlLen=%d)", printoutSpec.Name, !printoutSpec.Infinite, pageDOMCount, len(html)))
	// Convert image URLs to data URIs for PDF export
	// WKWebView cannot access HTTP URLs, so we need to embed images as data URIs
	// Track temporary files for cleanup
	var tempFiles []string
	defer func() {
		// Clean up all temporary files
		for _, tmpFile := range tempFiles {
			if err := os.Remove(tmpFile); err != nil {
				a.logError("Failed to remove PDF temporary file")
			} else {
				a.logInfo("Cleaned up PDF temporary file")
			}
		}
	}()

	// 画像変換の進捗を追跡するため、まず画像の数をカウント
	originalHTMLSize := len(html)
	imgRegex := regexp.MustCompile(`(<img[^>]+src=["'])([^"']+)(["'][^>]*>)`)
	matches := imgRegex.FindAllString(html, -1)
	totalImages := 0
	for _, match := range matches {
		parts := imgRegex.FindStringSubmatch(match)
		if len(parts) >= 4 {
			imgURL := parts[2]
			if strings.HasPrefix(imgURL, "/image/") || strings.HasPrefix(imgURL, "data/image/") {
				totalImages++
			}
		}
	}

	a.logInfo(fmt.Sprintf("PDF export: Starting image conversion (original HTML size: %d bytes, images: %d)", originalHTMLSize, totalImages))

	// 画像変換開始イベント
	if totalImages > 0 {
		runtime.EventsEmit(a.ctx, "pdf-export-progress", map[string]interface{}{
			"currentImage": 0,
			"totalImages":  totalImages,
			"htmlSize":     len(html),
			"stage":        "converting-images",
		})
	}

	conversionStartTime := time.Now()
	html, tempFiles = a.convertImageURLsToDataURIs(html, totalImages)
	conversionDuration := time.Since(conversionStartTime)

	// HTMLサイズの監視と警告
	finalHTMLSize := len(html)
	sizeIncrease := finalHTMLSize - originalHTMLSize
	a.logInfo(fmt.Sprintf("PDF export: Image conversion completed (duration: %v, original HTML: %d bytes, final HTML: %d bytes, increase: %d bytes)", conversionDuration, originalHTMLSize, finalHTMLSize, sizeIncrease))

	// デバッグ: 変換後のHTMLの内容を確認
	imgTagCount := strings.Count(html, "<img")
	dataImageCount := strings.Count(html, "data:image")
	a.logInfo(fmt.Sprintf("PDF export: DEBUG - After conversion: img tags=%d, data:image occurrences=%d", imgTagCount, dataImageCount))

	if finalHTMLSize > 1024*1024 {
		a.logError(fmt.Sprintf("PDF export: WARNING - HTML size exceeds 1MB (%d bytes)", finalHTMLSize))
	}
	if finalHTMLSize > 2*1024*1024 {
		a.logError(fmt.Sprintf("PDF export: ERROR - HTML size exceeds 2MB (%d bytes), PDF generation may fail", finalHTMLSize))
	}

	exportDir := filepath.Join(a.dataDir, "export")
	if err := ensurePrivateExportDirectory(exportDir); err != nil {
		return "", fmt.Errorf("failed to create export dir: %v", err)
	}
	base := fmt.Sprintf("export-%s.pdf", time.Now().UTC().Format("20060102-150405.000000000"))
	pdfPath := filepath.Join(exportDir, base)
	a.logInfo(fmt.Sprintf("ExportPDF start: html.len=%d", len(html)))

	// WKWebView読み込み開始イベント
	runtime.EventsEmit(a.ctx, "pdf-export-progress", map[string]interface{}{
		"currentImage": totalImages,
		"totalImages":  totalImages,
		"htmlSize":     len(html),
		"stage":        "loading-webview",
	})

	a.logInfo("ExportPDF: Calling KarteRenderer.ExportHTMLPDF...")
	if err := exportHTMLToPDFWithRenderer(a.ctx, html, pdfPath); err != nil {
		a.logError("ExportPDF renderer failed")
		return "", fmt.Errorf("PDF export failed: %w", err)
	}
	a.logInfo("ExportPDF: KarteRenderer.ExportHTMLPDF returned successfully")

	// PDF生成完了イベント
	runtime.EventsEmit(a.ctx, "pdf-export-progress", map[string]interface{}{
		"currentImage": totalImages,
		"totalImages":  totalImages,
		"htmlSize":     len(html),
		"stage":        "generating-pdf",
	})

	// Verify that the PDF file was actually created
	if _, err := os.Stat(pdfPath); os.IsNotExist(err) {
		a.logError("ExportPDF output was not created")
		return "", fmt.Errorf("PDF file was not created: %s", pdfPath)
	}

	// Get file info to verify it's not empty
	info, err := os.Stat(pdfPath)
	if err != nil {
		a.logError("ExportPDF output inspection failed")
		return "", fmt.Errorf("failed to stat PDF file: %w", err)
	}
	if info.Size() == 0 {
		a.logError("ExportPDF output is empty")
		return "", fmt.Errorf("PDF file is empty: %s", pdfPath)
	}
	if err := os.Chmod(pdfPath, 0o600); err != nil {
		return "", fmt.Errorf("failed to secure PDF file")
	}

	return pdfPath, nil
}

func ensurePrivateExportDirectory(exportDir string) error {
	if err := os.MkdirAll(exportDir, 0o700); err != nil {
		return err
	}
	return os.Chmod(exportDir, 0o700)
}

func exportHTMLToPDFWithRenderer(ctx context.Context, html, pdfPath string) error {
	tmp, err := os.CreateTemp("", "karte-renderer-*.html")
	if err != nil {
		return fmt.Errorf("create renderer HTML input: %w", err)
	}
	tmpPath := tmp.Name()
	defer os.Remove(tmpPath)

	if _, err := tmp.WriteString(html); err != nil {
		_ = tmp.Close()
		return fmt.Errorf("write renderer HTML input: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("close renderer HTML input: %w", err)
	}

	return exportRendererHTMLPDF(ctx, tmpPath, pdfPath, karterenderer.PDFOptions{
		Engine:          "auto",
		AllowLocalFiles: true,
	})
}

func (a *App) injectPDFRenderHelpers(html string) string {
	// Keep the fallback for older layouts and legacy markup. Renderer documents
	// already include their own fonts, libraries and bootstraps when needed.
	legacyMath := !strings.Contains(html, `id="karte-katex-bootstrap"`) &&
		(strings.Contains(html, `class="katex-inline"`) || strings.Contains(html, `class="katex-block"`))
	legacyMermaid := !strings.Contains(html, `id="karte-mermaid-bootstrap"`) &&
		(strings.Contains(html, `class="mermaid"`) || strings.Contains(html, `class="language-mermaid"`) || strings.Contains(html, `class="lang-mermaid"`))
	if (!legacyMath && !legacyMermaid) || strings.Contains(html, "karte-pdf-enhancers") {
		return html
	}
	html = ensurePDFRenderAssets(html, legacyMath, legacyMermaid)
	script := `<script id="karte-pdf-enhancers">
(function(legacyMath, legacyMermaid) {
  function decodeHtmlEntities(text) {
    var textarea = document.createElement('textarea');
    textarea.innerHTML = text;
    return textarea.value;
  }
  function renderKaTeX() {
    if (!legacyMath || typeof katex === 'undefined') return;
    document.querySelectorAll('.katex-inline').forEach(function(el) {
      if (el.querySelector('.katex')) return;
      var raw = el.innerHTML.trim();
      if (!raw) return;
      var math = decodeHtmlEntities(raw);
      try { katex.render(math, el, { throwOnError: false, displayMode: false }); } catch (e) {}
    });
    document.querySelectorAll('.katex-block').forEach(function(el) {
      if (el.querySelector('.katex')) return;
      var raw = el.innerHTML.trim();
      if (!raw) return;
      var math = decodeHtmlEntities(raw);
      try { katex.render(math, el, { throwOnError: false, displayMode: true }); } catch (e) {}
    });
  }
  function convertMermaidCodeBlocks() {
    var codeBlocks = document.querySelectorAll('pre > code.language-mermaid, pre > code.lang-mermaid');
    codeBlocks.forEach(function(code) {
      var pre = code.parentElement;
      if (!pre) return;
      var container = document.createElement('div');
      container.className = 'mermaid';
      container.textContent = code.textContent || '';
      pre.replaceWith(container);
    });
  }
  function renderMermaid() {
    if (!legacyMermaid || typeof mermaid === 'undefined') return;
    convertMermaidCodeBlocks();
    var nodes = document.querySelectorAll('.mermaid:not([data-processed])');
    if (nodes.length === 0) return;
    try {
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: 'loose',
        htmlLabels: true,
        flowchart: { htmlLabels: true },
        sequence: { htmlLabels: true }
      });
    } catch (e) {}
    try { mermaid.run({ nodes: nodes }); } catch (e) {}
  }
  function runAll() {
    renderKaTeX();
    renderMermaid();
  }
  function schedule() {
    var attempts = 0;
    var timer = setInterval(function() {
      attempts++;
      runAll();
      if (attempts > 200) {
        clearInterval(timer);
      }
      if ((!legacyMath || typeof katex !== 'undefined') && (!legacyMermaid || typeof mermaid !== 'undefined')) {
        clearInterval(timer);
      }
    }, 50);
  }
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', schedule);
  } else {
    schedule();
  }
})(` + fmt.Sprintf("%t, %t", legacyMath, legacyMermaid) + `);
</script>`
	if strings.Contains(html, "</body>") {
		return strings.Replace(html, "</body>", script+"</body>", 1)
	}
	if strings.Contains(html, "</html>") {
		return strings.Replace(html, "</html>", script+"</html>", 1)
	}
	return html + script
}

func ensurePDFRenderAssets(html string, legacyMath, legacyMermaid bool) string {
	const (
		mermaidCDN = "https://cdn.jsdelivr.net/npm/mermaid/dist/mermaid.min.js"
		katexCSS   = "https://cdn.jsdelivr.net/npm/katex@latest/dist/katex.min.css"
		katexJS    = "https://cdn.jsdelivr.net/npm/katex@latest/dist/katex.min.js"
	)

	var inserts []string
	if legacyMermaid && !strings.Contains(html, mermaidCDN) {
		inserts = append(inserts, `<script src="`+mermaidCDN+`"></script>`)
	}
	if legacyMath && !strings.Contains(html, katexCSS) {
		inserts = append(inserts, `<link rel="stylesheet" href="`+katexCSS+`">`)
	}
	if legacyMath && !strings.Contains(html, katexJS) {
		inserts = append(inserts, `<script src="`+katexJS+`"></script>`)
	}
	if len(inserts) == 0 {
		return html
	}

	injection := strings.Join(inserts, "\n")
	if strings.Contains(html, "</head>") {
		return strings.Replace(html, "</head>", injection+"\n</head>", 1)
	}
	if strings.Contains(html, "<head>") {
		return strings.Replace(html, "<head>", "<head>\n"+injection+"\n", 1)
	}
	if match := documentRootTag.FindStringIndex(html); match != nil {
		return html[:match[1]] + "<head>" + injection + "</head>" + html[match[1]:]
	}
	if strings.Contains(strings.ToLower(html), "<!doctype html>") {
		re := regexp.MustCompile(`(?i)<!doctype html>`)
		return re.ReplaceAllString(html, "<!doctype html>\n<head>\n"+injection+"\n</head>")
	}
	return injection + "\n" + html
}

func (a *App) applyPrintoutConfigToPreviewHTML(html string, frontMatter *fm.FrontMatter) string {
	spec := printout.Resolve("")
	raw := ""
	if frontMatter != nil {
		raw = strings.TrimSpace(frontMatter.Printout)
		spec = printout.Resolve(raw)
	}
	if raw != "" && spec.Name == printout.Infinite && !strings.EqualFold(raw, printout.Infinite) {
		a.logInfo(fmt.Sprintf("PreviewMarkdown: unknown printout %q, fallback to infinite", raw))
	}
	html = upsertPrintoutMeta(html, spec.Name)
	html = setHTMLDataPrintoutAttr(html, spec.Name)
	if spec.Infinite {
		return html
	}
	return injectPrintoutLayout(html, spec)
}

func upsertPrintoutMeta(html, printoutName string) string {
	meta := fmt.Sprintf(`<meta name="karte-printout" content="%s">`, printoutName)
	metaRe := regexp.MustCompile(`(?i)<meta[^>]+name=["']karte-printout["'][^>]*>`)
	if metaRe.MatchString(html) {
		return metaRe.ReplaceAllString(html, meta)
	}
	return injectIntoHead(html, meta)
}

func setHTMLDataPrintoutAttr(html, printoutName string) string {
	if match := documentRootTag.FindStringIndex(html); match != nil {
		tag := html[match[0]:match[1]]
		attr := fmt.Sprintf(` data-printout="%s"`, printoutName)
		attrRe := regexp.MustCompile(`(?i)\sdata-printout=["'][^"']*["']`)
		tag = attrRe.ReplaceAllString(tag[:len(tag)-1], "") + attr + ">"
		return html[:match[0]] + tag + html[match[1]:]
	}
	return `<html data-printout="` + printoutName + `">` + html + `</html>`
}

var documentRootTag = regexp.MustCompile(`(?i)<html(?:\s[^>]*)?>`)

func injectIntoHead(html, fragment string) string {
	if strings.Contains(html, "</head>") {
		return strings.Replace(html, "</head>", fragment+"\n</head>", 1)
	}
	if strings.Contains(html, "<head>") {
		return strings.Replace(html, "<head>", "<head>\n"+fragment+"\n", 1)
	}
	if match := documentRootTag.FindStringIndex(html); match != nil {
		return html[:match[1]] + "<head>" + fragment + "</head>" + html[match[1]:]
	}
	if strings.Contains(strings.ToLower(html), "<!doctype html>") {
		re := regexp.MustCompile(`(?i)<!doctype html>`)
		return re.ReplaceAllString(html, "<!doctype html>\n<head>\n"+fragment+"\n</head>")
	}
	return "<head>\n" + fragment + "\n</head>\n" + html
}

func countPrintPageSections(html string) int {
	re := regexp.MustCompile(`(?is)<section[^>]*class=["'][^"']*\bkarte-print-page\b[^"']*["'][^>]*>`)
	return len(re.FindAllStringIndex(html, -1))
}

func extractMetaContent(html, name string) string {
	pattern := fmt.Sprintf(`(?is)<meta[^>]*name=["']%s["'][^>]*content=["']([^"']*)["'][^>]*>`, regexp.QuoteMeta(name))
	re := regexp.MustCompile(pattern)
	m := re.FindStringSubmatch(html)
	if len(m) >= 2 {
		return m[1]
	}
	return ""
}

func injectPrintoutLayout(html string, spec printout.Spec) string {
	styleTagRe := regexp.MustCompile(`(?is)<style[^>]*id=["']karte-printout-style["'][^>]*>.*?</style>`)
	scriptTagRe := regexp.MustCompile(`(?is)<script[^>]*id=["']karte-printout-pagination["'][^>]*>.*?</script>`)
	html = styleTagRe.ReplaceAllString(html, "")
	html = scriptTagRe.ReplaceAllString(html, "")

	contentWidthMM := spec.WidthMM - 24.0
	contentHeightMM := spec.HeightMM - 24.0
	if contentWidthMM < 10 {
		contentWidthMM = spec.WidthMM
	}
	if contentHeightMM < 10 {
		contentHeightMM = spec.HeightMM
	}

	style := fmt.Sprintf(`<style id="karte-printout-style">
:root {
  --karte-print-page-width: %.3gmm;
  --karte-print-page-height: %.3gmm;
  --karte-print-content-width: %.3gmm;
  --karte-print-content-height: %.3gmm;
}
@page {
  size: %.3gmm %.3gmm;
  margin: 0;
}
html[data-printout]:not([data-printout="infinite"]) main.container {
  max-width: none !important;
  margin: 0 auto !important;
  padding: 16px !important;
}
html[data-printout]:not([data-printout="infinite"]) article {
  background: transparent !important;
  border: 0 !important;
  border-radius: 0 !important;
  padding: 0 !important;
  inline-size: var(--karte-print-page-width);
  max-inline-size: var(--karte-print-page-width);
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-pages {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 16px;
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-page {
  width: var(--karte-print-page-width);
  height: var(--karte-print-page-height);
  box-sizing: border-box;
  background: #fff;
  color: inherit;
  overflow: hidden;
  border: 1px solid #ddd;
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
  break-after: page;
  page-break-after: always;
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-page:last-child {
  break-after: auto;
  page-break-after: auto;
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content {
  box-sizing: border-box;
  inline-size: 100%%;
  block-size: 100%%;
  padding: 12mm;
  overflow: hidden;
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content * {
  box-sizing: border-box;
  max-inline-size: 100%% !important;
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content p,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content li,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content h1,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content h2,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content h3,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content h4,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content h5,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content h6,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content td,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content th {
  overflow-wrap: anywhere;
  word-break: break-word;
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content img,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content table,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content pre,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content code {
  max-inline-size: 100%% !important;
}
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content table,
html[data-printout]:not([data-printout="infinite"]) .karte-print-page-content pre {
  overflow-x: auto;
}
@media print {
  html[data-printout]:not([data-printout="infinite"]) body {
    background: #fff !important;
  }
  html[data-printout]:not([data-printout="infinite"]) main.container {
    margin: 0 !important;
    padding: 0 !important;
  }
  html[data-printout]:not([data-printout="infinite"]) .karte-print-pages {
    gap: 0;
  }
  html[data-printout]:not([data-printout="infinite"]) .karte-print-page {
    margin: 0;
    border: 0;
    box-shadow: none;
  }
}
</style>`, spec.WidthMM, spec.HeightMM, contentWidthMM, contentHeightMM, spec.WidthMM, spec.HeightMM)

	script := `<script id="karte-printout-pagination">
` + kartePrintoutPaginationRuntime + `
window.__karteRunPrintoutPagination && window.__karteRunPrintoutPagination(window.document);
</script>`

	html = injectIntoHead(html, style)
	if strings.Contains(html, "</body>") {
		return strings.Replace(html, "</body>", script+"\n</body>", 1)
	}
	return html + "\n" + script
}

// convertImageURLsToDataURIs converts image URLs in HTML to data URIs
// This is necessary for PDF export because WKWebView cannot access HTTP URLs
// Returns the converted HTML and a list of temporary files that need to be cleaned up
func (a *App) convertImageURLsToDataURIs(html string, totalImages int) (string, []string) {
	var tempFiles []string
	var currentImage int
	var totalDataURISize int64 // 総Data URIサイズを追跡
	// Match img tags with src attributes
	imgRegex := regexp.MustCompile(`(<img[^>]+src=["'])([^"']+)(["'][^>]*>)`)

	convertedHTML := imgRegex.ReplaceAllStringFunc(html, func(match string) string {
		parts := imgRegex.FindStringSubmatch(match)
		if len(parts) < 4 {
			return match
		}

		prefix := parts[1]
		imgURL := parts[2]
		suffix := parts[3]

		var imgPath string

		imgURL = strings.ReplaceAll(imgURL, "\\", "/")

		// Process URLs that start with /image/
		if strings.HasPrefix(imgURL, "/image/") {
			// Extract the image path (remove /image/ prefix)
			// URL format: /image/data/image/xxx.webp -> actual path: data/image/xxx.webp
			imgPath = strings.TrimPrefix(imgURL, "/image/")
		} else if strings.HasPrefix(imgURL, "data/image/") {
			// Process paths that start with data/image/ directly (e.g., from Marp mode)
			imgPath = imgURL
		} else {
			// Skip other URLs (e.g., http://, https://, data: URIs already)
			return match
		}

		// プログレスイベントを発行
		currentImage++
		if totalImages > 0 {
			runtime.EventsEmit(a.ctx, "pdf-export-progress", map[string]interface{}{
				"currentImage": currentImage,
				"totalImages":  totalImages,
				"htmlSize":     len(html),
				"stage":        "converting-images",
			})
		}

		// Convert to absolute file path
		var absPath string
		if filepath.IsAbs(imgPath) {
			absPath = imgPath
		} else {
			absPath = filepath.Join(a.dataDir, filepath.FromSlash(imgPath))
		}

		if a.isDecisionStoragePath(absPath) {
			return match
		}
		// Check file size before reading
		fileInfo, err := os.Stat(absPath)
		if err != nil {
			a.logError("Failed to inspect image file for PDF export")
			return match // Return original if file cannot be accessed
		}

		// Check if file size exceeds limit
		if fileInfo.Size() > maxImageSizeForPDF {
			a.logError(fmt.Sprintf("Image file too large for PDF export (size: %d bytes, limit: %d bytes)", fileInfo.Size(), maxImageSizeForPDF))
			return match // Return original if file is too large
		}

		// Read image file
		imgData, err := os.ReadFile(absPath)
		if err != nil {
			a.logError("Failed to read image file for PDF export")
			return match // Return original if file cannot be read
		}
		originalSize := len(imgData)

		// Determine MIME type and process image
		ext := strings.ToLower(filepath.Ext(absPath))
		var img image.Image

		// Decode image
		if ext == ".webp" {
			// //TODO webp.Decode()でエラーが発生する。この部分はなくても(無いほうが)動くっぽい
			// // WebP画像の検証と変換
			// img, err = webp.Decode(bytes.NewReader(imgData))
			// if err != nil {
			// 	a.logError(fmt.Sprintf("Failed to decode WebP image for PDF export: %s, error: %v", absPath, err))
			// 	return match // Return original if WebP cannot be decoded
			// }
			// originalBounds := img.Bounds()
			// a.logInfo(fmt.Sprintf("PDF export: WebP image size: %s (width: %d, height: %d, file size: %d bytes)", absPath, originalBounds.Dx(), originalBounds.Dy(), originalSize))
			a.logInfo("###SKIP webp.Decode()###")
			// imageとして生データのDecodeは可能だった。やはりwebpファイルのデータに不備がある?
			// else{}のコードをそのまま移植。普通にこれで動く
			img, _, err = image.Decode(bytes.NewReader(imgData))
			if err != nil {
				a.logError("Failed to decode image for PDF export")
				return match // Return original if image cannot be decoded
			}
			originalBounds := img.Bounds()
			a.logInfo(fmt.Sprintf("PDF export: Image size (width: %d, height: %d, file size: %d bytes)", originalBounds.Dx(), originalBounds.Dy(), originalSize))
		} else if ext == ".svg" {
			// SVGはリサイズできないので、そのまま使用
			base64Data := base64.StdEncoding.EncodeToString(imgData)
			dataURI := fmt.Sprintf("data:image/svg+xml;base64,%s", base64Data)
			dataURISize := len(dataURI)
			totalDataURISize += int64(dataURISize)
			a.logInfo(fmt.Sprintf("PDF export: Converted SVG image %d/%d (original: %d bytes, data URI: %d bytes)", currentImage, totalImages, originalSize, dataURISize))
			return prefix + dataURI + suffix
		} else {
			// For non-WebP images, decode
			img, _, err = image.Decode(bytes.NewReader(imgData))
			if err != nil {
				a.logError("Failed to decode image for PDF export")
				return match // Return original if image cannot be decoded
			}
			originalBounds := img.Bounds()
			a.logInfo(fmt.Sprintf("PDF export: Image size (width: %d, height: %d, file size: %d bytes)", originalBounds.Dx(), originalBounds.Dy(), originalSize))
		}

		// Create optimized temporary PNG file
		imageStartTime := time.Now()
		tmpFile, err := a.createOptimizedImageTempFile(img, absPath)
		if err != nil {
			a.logError("Failed to create optimized image for PDF export")
			return match // Return original if temp file creation fails
		}

		// Add to cleanup list
		tempFiles = append(tempFiles, tmpFile)

		// Read the temporary file and convert to data URI
		tmpData, err := os.ReadFile(tmpFile)
		if err != nil {
			a.logError("Failed to read optimized image for PDF export")
			return match
		}

		// Encode to base64
		base64Data := base64.StdEncoding.EncodeToString(tmpData)
		dataURISize := len(base64Data) + len("data:image/png;base64,") // Data URIの実際のサイズ
		totalDataURISize += int64(dataURISize)

		// Create data URI (always PNG for optimized images)
		dataURI := fmt.Sprintf("data:image/png;base64,%s", base64Data)
		imageDuration := time.Since(imageStartTime)

		a.logInfo(fmt.Sprintf("PDF export: Converted image %d/%d (original: %d bytes, temp file: %d bytes, data URI: %d bytes, duration: %v)", currentImage, totalImages, originalSize, len(tmpData), dataURISize, imageDuration))

		return prefix + dataURI + suffix
	})

	a.logInfo(fmt.Sprintf("PDF export: Image conversion summary - total images: %d, total Data URI size: %d bytes", totalImages, totalDataURISize))

	return convertedHTML, tempFiles
}

// resizeImageIfNeeded resizes an image if its longer edge exceeds maxWidth, maintaining aspect ratio
func resizeImageIfNeeded(img image.Image, maxWidth int) image.Image {
	bounds := img.Bounds()
	width := bounds.Dx()
	height := bounds.Dy()

	// 長辺がmaxWidth以下の場合はリサイズ不要
	longerEdge := width
	if height > width {
		longerEdge = height
	}

	if longerEdge <= maxWidth {
		return img
	}

	// 長辺をmaxWidthに合わせてリサイズ
	var newWidth, newHeight int
	if width > height {
		// 横長画像: 横幅を基準
		newWidth = maxWidth
		newHeight = (height * maxWidth) / width
	} else {
		// 縦長画像: 高さを基準
		newHeight = maxWidth
		newWidth = (width * maxWidth) / height
	}

	// Create a new RGBA image for the resized image
	resized := image.NewRGBA(image.Rect(0, 0, newWidth, newHeight))

	// Use high-quality resampling (CatmullRom is good for downscaling)
	// draw.Src is used instead of draw.Over for golang.org/x/image/draw
	draw.CatmullRom.Scale(resized, resized.Bounds(), img, bounds, draw.Src, nil)

	return resized
}

// createOptimizedImageTempFile creates an optimized PNG temporary file from an image
// Returns the temporary file path and error
// The image is resized if needed and encoded as PNG (lossless compression)
func (a *App) createOptimizedImageTempFile(img image.Image, originalPath string) (string, error) {
	// Resize if needed (longer edge <= 1920px)
	originalBounds := img.Bounds()
	img = resizeImageIfNeeded(img, maxImageWidthForPDF)
	if img.Bounds().Dx() != originalBounds.Dx() || img.Bounds().Dy() != originalBounds.Dy() {
		a.logInfo(fmt.Sprintf("PDF export: Resized image: %s (original: %dx%d, resized: %dx%d)", originalPath, originalBounds.Dx(), originalBounds.Dy(), img.Bounds().Dx(), img.Bounds().Dy()))
	}

	// Create temporary file
	tmpDir := os.TempDir()
	if tmpDir == "" {
		tmpDir = "."
	}
	tmpFile := filepath.Join(tmpDir, fmt.Sprintf("karte-pdf-img-%d-%d.png", time.Now().UnixNano(), os.Getpid()))

	// Encode as PNG (lossless compression)
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		return "", fmt.Errorf("failed to encode image to PNG: %w", err)
	}

	finalData := pngBuf.Bytes()

	// Write to temporary file
	if err := os.WriteFile(tmpFile, finalData, 0644); err != nil {
		return "", fmt.Errorf("failed to write temporary file: %w", err)
	}

	a.logInfo(fmt.Sprintf("PDF export: Created optimized PNG temp file: %s (size: %d bytes)", tmpFile, len(finalData)))

	return tmpFile, nil
}

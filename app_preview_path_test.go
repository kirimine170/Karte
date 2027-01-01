package main

import (
	"encoding/json"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"karte/internal/clip"
	"karte/internal/webpchunk"
)

func TestPersonalPreviewIsSelfContained(t *testing.T) {
	app := &App{dataDir: t.TempDir()}
	theme := filepath.Join(app.dataDir, "themes", "default", "preview.html")
	if err := os.MkdirAll(filepath.Dir(theme), 0700); err != nil {
		t.Fatal(err)
	}
	for name, data := range map[string]string{
		theme:                                   `<script id="workspace-script">alert(1)</script>{{CONTENT}}`,
		filepath.Join(app.dataDir, "local.md"):  "workspace only",
		filepath.Join(app.dataDir, "local.csv"): "x,y\n1,2\n",
	} {
		if err := os.WriteFile(name, []byte(data), 0600); err != nil {
			t.Fatal(err)
		}
	}
	markdown := `---
marp: true
layout: workspace
---

# Note

@import(type=md path=local.md)

@chart(type=scatter path=local.csv x=x y=y)

@chart(path=missing.csv x=x y=y)

@figure(id=local src=local.png)

![Alt text](/image/local.png)

$x$ and $$y$$

$$$z$$$

` + "```mermaid\nflowchart LR\nA --> B\n```\n\n" + `<p onclick="alert(1)">Safe text</p>

</body><head><script id="note-script">alert(1)</script></head><body>

<iframe src="/image/local.png"></iframe>
`
	html, err := app.PreviewMarkdownForPath("karte-personal/example.md", markdown)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`<h1>Note</h1>`, `@import(type=md path=local.md)`, `@chart(type=scatter path=local.csv`,
		`@chart(path=missing.csv`, `@figure(id=local src=local.png)`, `Alt text`, `<p>Safe text</p>`,
		`data-katex="x"`, `data-katex="y"`, `data-katex="z"`, `data-mermaid="flowchart LR`,
		`id="karte-katex-bootstrap"`, `id="karte-mermaid-bootstrap"`, `script-src 'sha256-`} {
		if !strings.Contains(html, want) {
			t.Errorf("Personal preview is missing %q", want)
		}
	}
	_, body, _ := strings.Cut(html, "</head>")
	for _, unwanted := range []string{`onclick=`, `<script`, `<iframe`, `<img`, `<svg`, `workspace only`, `class="karte-chart`, `class="marp-slide`} {
		if strings.Contains(body, unwanted) {
			t.Errorf("Personal preview body contains %q", unwanted)
		}
	}
	if strings.Contains(html, `id="workspace-script"`) || strings.Contains(html, `id="note-script"`) {
		t.Fatal("Personal preview includes a script from outside the renderer")
	}
}

func TestLocalPreviewUsesRendererAssets(t *testing.T) {
	app := &App{dataDir: t.TempDir()}
	if err := os.WriteFile(filepath.Join(app.dataDir, "points.csv"), []byte("x,y\n1,2\n"), 0600); err != nil {
		t.Fatal(err)
	}
	markdown := "$x$\n\n$$y$$\n\n$$$z$$$\n\n```mermaid\nflowchart LR\nA --> B\n```\n\n@chart(path=points.csv x=x y=y)"
	html, err := app.PreviewMarkdownForPath("content/note.md", markdown)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{`data-katex="x"`, `data-katex="y"`, `data-katex="z"`, `class="karte-chart"`,
		`data-mermaid="flowchart LR`, `const dark = theme ? theme === "dark"`, `securityLevel: "strict"`, `<HtmlDomNode>`} {
		if !strings.Contains(html, want) {
			t.Errorf("local preview is missing %q", want)
		}
	}
	if strings.Contains(html, `<HtmlDomNode data-printout=`) {
		t.Fatal("printout attributes modified the KaTeX library")
	}
	if got := app.injectPDFRenderHelpers(html); got != html || strings.Contains(got, "cdn.jsdelivr.net") {
		t.Fatal("PDF export added legacy helpers to a document with bundled libraries")
	}
	legacy := `<html><head></head><body><div class="mermaid">flowchart LR</div></body></html>`
	if got := app.injectPDFRenderHelpers(legacy); !strings.Contains(got, "karte-pdf-enhancers") || !strings.Contains(got, "/mermaid/dist/mermaid.min.js") {
		t.Fatal("PDF export lost legacy Mermaid support")
	}

	t.Run("layout with legacy loaders", func(t *testing.T) {
		layout := filepath.Join("themes", "default", "preview.html")
		content, err := os.ReadFile(layout)
		if err != nil {
			t.Fatal(err)
		}
		workspaceLayout := filepath.Join(app.dataDir, layout)
		if err := os.MkdirAll(filepath.Dir(workspaceLayout), 0700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(workspaceLayout, content, 0600); err != nil {
			t.Fatal(err)
		}
		html, err := app.PreviewMarkdownForPath("content/note.md", markdown)
		if err != nil {
			t.Fatal(err)
		}
		for _, unwanted := range []string{"cdn.jsdelivr.net/npm/mermaid", "cdn.jsdelivr.net/npm/katex", "mermaid.initialize({ startOnLoad: true });"} {
			if strings.Contains(html, unwanted) {
				t.Errorf("offline rendering kept a legacy loader %q", unwanted)
			}
		}
		if !strings.Contains(html, `<article>`) || !strings.Contains(html, `id="karte-mermaid-bootstrap"`) {
			t.Fatal("expected the workspace layout and bundled Mermaid")
		}
	})
}

func TestPreviewMarkdownForPathResolvesDocumentRelativeImages(t *testing.T) {
	dataDir := t.TempDir()
	imagePath := filepath.Join(dataDir, "content", "clips", "assets", "example", "image-001.png")
	if err := os.MkdirAll(filepath.Dir(imagePath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(imagePath, []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	html, err := app.PreviewMarkdownForPath("content/clips/example.md", `# Example

![diagram](assets/example/image-001.png)
`)
	if err != nil {
		t.Fatalf("PreviewMarkdownForPath returned error: %v", err)
	}
	if !strings.Contains(html, `src="/image/content/clips/assets/example/image-001.png"`) {
		t.Fatalf("expected resolved image URL, got:\n%s", html)
	}
}

func TestPreviewMarkdownForPathKeepsMissingRelativeImagesUnchanged(t *testing.T) {
	app := &App{dataDir: t.TempDir()}
	html, err := app.PreviewMarkdownForPath("content/clips/example.md", `![diagram](assets/example/missing.png)`)
	if err != nil {
		t.Fatalf("PreviewMarkdownForPath returned error: %v", err)
	}
	if strings.Contains(html, `/image/content/clips/assets/example/missing.png`) {
		t.Fatalf("missing image should not be rewritten, got:\n%s", html)
	}
}

func TestPDFAssetHandlerSupportsUnicodeAndOneDrivePaths(t *testing.T) {
	dataDir := t.TempDir()
	relativePath := filepath.Join("content", "OneDrive - 研究室", "日本語 メモ😀.pdf")
	absolutePath := filepath.Join(dataDir, relativePath)
	if err := os.MkdirAll(filepath.Dir(absolutePath), 0o755); err != nil {
		t.Fatal(err)
	}
	want := []byte("%PDF-1.4\n%%EOF\n")
	if err := os.WriteFile(absolutePath, want, 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	urlPath, err := app.GetPdfFileURL(filepath.ToSlash(relativePath))
	if err != nil {
		t.Fatal(err)
	}
	request := httptest.NewRequest(http.MethodGet, urlPath, nil)
	response := httptest.NewRecorder()
	app.createAssetHandler().ServeHTTP(response, request)
	if response.Code != http.StatusOK {
		t.Fatalf("GET %s returned %d: %s", urlPath, response.Code, response.Body.String())
	}
	if got := response.Body.Bytes(); string(got) != string(want) {
		t.Fatalf("unexpected PDF response: %q", got)
	}
	if contentType := response.Header().Get("Content-Type"); contentType != "application/pdf" {
		t.Fatalf("Content-Type = %q, want application/pdf", contentType)
	}
}

func TestEnableMarpInFrontMatterPreservesPresentationFields(t *testing.T) {
	content := "---\ntitle: Quarterly Review\nheader: Team update\nfooter: Confidential\npaginate: true\naspectRatio: 16:9\nmarpTheme: uncover\ncustom: retained\n---\n# Results\n"
	want := "---\nmarp: true\ntitle: Quarterly Review\nheader: Team update\nfooter: Confidential\npaginate: true\naspectRatio: 16:9\nmarpTheme: uncover\ncustom: retained\n---\n# Results\n"

	if got := enableMarpInFrontMatter(content); got != want {
		t.Fatalf("front matter was not preserved when enabling Marp:\nwant:\n%s\ngot:\n%s", want, got)
	}
}

func TestGetImageListIncludesWebClipAssets(t *testing.T) {
	dataDir := t.TempDir()
	assetPath := filepath.Join(dataDir, "content", "clips", "assets", "example", "image-001.png")
	if err := os.MkdirAll(filepath.Dir(assetPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(assetPath, []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	images := app.GetImageList()
	if len(images) != 1 {
		t.Fatalf("expected one image, got %d: %#v", len(images), images)
	}
	if images[0].Path != "content/clips/assets/example/image-001.png" {
		t.Fatalf("unexpected image path: %s", images[0].Path)
	}
}

func TestGetImageListPrefersWebPForWebClipAssets(t *testing.T) {
	dataDir := t.TempDir()
	assetDir := filepath.Join(dataDir, "content", "clips", "assets", "example")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assetDir, "image-001.png"), []byte("png"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assetDir, "image-001.webp"), []byte("webp"), 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	images := app.GetImageList()
	if len(images) != 1 {
		t.Fatalf("expected one deduped image, got %d: %#v", len(images), images)
	}
	if images[0].Path != "content/clips/assets/example/image-001.webp" {
		t.Fatalf("expected webp to be preferred, got %s", images[0].Path)
	}
	if images[0].OriginalPath != "content/clips/assets/example/image-001.png" {
		t.Fatalf("expected original path to point to png, got %s", images[0].OriginalPath)
	}
}

func TestWebClipConversionUpdatesMarkdownToWebP(t *testing.T) {
	dataDir := t.TempDir()
	assetDir := filepath.Join(dataDir, "content", "clips", "assets", "example")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeTestPNG(filepath.Join(assetDir, "image-001.png")); err != nil {
		t.Fatal(err)
	}
	markdownPath := filepath.Join(dataDir, "content", "clips", "example.md")
	if err := os.WriteFile(markdownPath, []byte("![diagram](assets/example/image-001.png)\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	err := app.processWebClipConversionJob(webClipConversionJob{
		MarkdownPath: "content/clips/example.md",
		AssetDir:     "content/clips/assets/example",
	}, 0)
	if err != nil {
		t.Fatalf("conversion job returned error: %v", err)
	}

	if _, err := os.Stat(filepath.Join(assetDir, "image-001.webp")); err != nil {
		t.Fatalf("expected webp file: %v", err)
	}
	content, err := os.ReadFile(markdownPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(content), "assets/example/image-001.webp") {
		t.Fatalf("expected markdown to reference webp, got:\n%s", content)
	}
	if strings.Contains(string(content), "assets/example/image-001.png") {
		t.Fatalf("expected markdown png reference to be replaced, got:\n%s", content)
	}
}

func TestWebClipConversionEmbedsMetadataChunk(t *testing.T) {
	dataDir := t.TempDir()
	assetDir := filepath.Join(dataDir, "content", "clips", "assets", "example")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeTestPNG(filepath.Join(assetDir, "image-001.png")); err != nil {
		t.Fatal(err)
	}
	manifest := clip.ImageManifest{
		Schema: clip.ImageManifestSchema,
		Images: []clip.ImageManifestItem{{
			LocalPath:         "content/clips/assets/example/image-001.png",
			MarkdownReference: "assets/example/image-001.png",
			ImageURL:          "/images/diagram.png",
			ResolvedImageURL:  "https://example.test/images/diagram.png",
			PageURL:           "https://example.test/article",
			SiteName:          "Example Site",
			PageTitle:         "Example Article",
			HTMLAlt:           "diagram",
			HTMLCaption:       "Figure 1",
			CapturedAt:        "2026-06-05T10:11:12+09:00",
			HTTPStatus:        200,
			ContentType:       "image/png",
			ETag:              `"abc"`,
			LastModified:      "Fri, 05 Jun 2026 01:11:12 GMT",
			OriginalFormat:    "image/png",
		}},
	}
	manifestBytes, err := json.Marshal(manifest)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assetDir, clip.ImageManifestFile), manifestBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	markdownPath := filepath.Join(dataDir, "content", "clips", "example.md")
	if err := os.WriteFile(markdownPath, []byte("![diagram](assets/example/image-001.png)\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	err = app.processWebClipConversionJob(webClipConversionJob{
		MarkdownPath: "content/clips/example.md",
		AssetDir:     "content/clips/assets/example",
	}, 0)
	if err != nil {
		t.Fatalf("conversion job returned error: %v", err)
	}

	metadataBytes, err := webpchunk.ReadMetadataFromWebP(filepath.Join(assetDir, "image-001.webp"))
	if err != nil {
		t.Fatalf("read webp metadata: %v", err)
	}
	if len(metadataBytes) == 0 {
		t.Fatal("expected webp metadata chunk")
	}
	var metadata struct {
		Schema string
		Source struct {
			Kind        string
			PageURL     string `json:"page_url"`
			HTMLAlt     string `json:"html_alt"`
			HTMLCaption string `json:"html_caption"`
		}
		Capture struct {
			Method     string
			HTTPStatus int `json:"http_status"`
			ETag       string
		}
		Relations struct {
			DocumentPath      string `json:"document_path"`
			MarkdownReference string `json:"markdown_reference"`
		}
		Processing struct {
			OriginalFormat string `json:"original_format"`
			ConvertedTo    string `json:"converted_to"`
		}
	}
	if err := json.Unmarshal(metadataBytes, &metadata); err != nil {
		t.Fatalf("parse webp metadata: %v\n%s", err, metadataBytes)
	}
	if metadata.Schema != "karte.image.metadata.v1" {
		t.Fatalf("unexpected schema: %s", metadata.Schema)
	}
	if metadata.Source.Kind != "web_clip" || metadata.Source.PageURL != "https://example.test/article" {
		t.Fatalf("unexpected source metadata: %#v", metadata.Source)
	}
	if metadata.Source.HTMLAlt != "diagram" || metadata.Source.HTMLCaption != "Figure 1" {
		t.Fatalf("unexpected html metadata: %#v", metadata.Source)
	}
	if metadata.Capture.Method != "url_clip" || metadata.Capture.HTTPStatus != 200 || metadata.Capture.ETag != `"abc"` {
		t.Fatalf("unexpected capture metadata: %#v", metadata.Capture)
	}
	if metadata.Relations.DocumentPath != "content/clips/example.md" {
		t.Fatalf("unexpected document path: %s", metadata.Relations.DocumentPath)
	}
	if metadata.Relations.MarkdownReference != "assets/example/image-001.webp" {
		t.Fatalf("unexpected markdown reference: %s", metadata.Relations.MarkdownReference)
	}
	if metadata.Processing.OriginalFormat != "image/png" || metadata.Processing.ConvertedTo != "image/webp" {
		t.Fatalf("unexpected processing metadata: %#v", metadata.Processing)
	}

	userMetadata, err := app.GetImageMetadata("content/clips/assets/example/image-001.webp")
	if err != nil {
		t.Fatalf("GetImageMetadata returned error: %v", err)
	}
	if strings.Contains(userMetadata, "web_clip:") {
		t.Fatalf("user metadata should not include KMTD web_clip section, got:\n%s", userMetadata)
	}

	systemMetadata, err := app.GetImageSystemMetadata("content/clips/assets/example/image-001.webp")
	if err != nil {
		t.Fatalf("GetImageSystemMetadata returned error: %v", err)
	}
	if !strings.Contains(systemMetadata, "schema: karte.image.metadata.v1") {
		t.Fatalf("expected system metadata schema, got:\n%s", systemMetadata)
	}
	if !strings.Contains(systemMetadata, "page_url: https://example.test/article") {
		t.Fatalf("expected system metadata to include page url, got:\n%s", systemMetadata)
	}
	if !strings.Contains(systemMetadata, "markdown_reference: assets/example/image-001.webp") {
		t.Fatalf("expected system metadata to include markdown reference, got:\n%s", systemMetadata)
	}
}

func TestSaveImageSystemMetadataUpdatesKMTDChunk(t *testing.T) {
	dataDir := t.TempDir()
	assetDir := filepath.Join(dataDir, "content", "clips", "assets", "example")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeTestPNG(filepath.Join(assetDir, "image-001.png")); err != nil {
		t.Fatal(err)
	}
	app := &App{dataDir: dataDir}
	if err := app.convertImageFileToWebP(filepath.Join(assetDir, "image-001.png"), filepath.Join(assetDir, "image-001.webp"), ".png"); err != nil {
		t.Fatal(err)
	}

	ok, err := app.SaveImageSystemMetadata("content/clips/assets/example/image-001.webp", `schema: karte.image.metadata.v1
source:
  kind: web_clip
  page_url: https://example.test/updated
`)
	if err != nil {
		t.Fatalf("SaveImageSystemMetadata returned error: %v", err)
	}
	if !ok {
		t.Fatal("SaveImageSystemMetadata returned false")
	}

	metadataBytes, err := webpchunk.ReadMetadataFromWebP(filepath.Join(assetDir, "image-001.webp"))
	if err != nil {
		t.Fatalf("read webp metadata: %v", err)
	}
	if !strings.Contains(string(metadataBytes), "https://example.test/updated") {
		t.Fatalf("expected updated metadata chunk, got:\n%s", metadataBytes)
	}
}

func TestWebClipConversionSkipsExistingWebP(t *testing.T) {
	dataDir := t.TempDir()
	assetDir := filepath.Join(dataDir, "content", "clips", "assets", "example")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := writeTestPNG(filepath.Join(assetDir, "image-001.png")); err != nil {
		t.Fatal(err)
	}
	webpPath := filepath.Join(assetDir, "image-001.webp")
	if err := os.WriteFile(webpPath, []byte("existing-webp"), 0o644); err != nil {
		t.Fatal(err)
	}
	markdownPath := filepath.Join(dataDir, "content", "clips", "example.md")
	if err := os.WriteFile(markdownPath, []byte("![diagram](assets/example/image-001.png)\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	err := app.processWebClipConversionJob(webClipConversionJob{
		MarkdownPath: "content/clips/example.md",
		AssetDir:     "content/clips/assets/example",
	}, 0)
	if err != nil {
		t.Fatalf("conversion job returned error: %v", err)
	}
	webpContent, err := os.ReadFile(webpPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(webpContent) != "existing-webp" {
		t.Fatalf("existing webp should not be overwritten, got %q", webpContent)
	}
	markdownContent, err := os.ReadFile(markdownPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(markdownContent), "assets/example/image-001.png") {
		t.Fatalf("markdown should stay unchanged when conversion is skipped, got:\n%s", markdownContent)
	}
}

func TestWebClipConversionKeepsOriginalOnFailure(t *testing.T) {
	dataDir := t.TempDir()
	assetDir := filepath.Join(dataDir, "content", "clips", "assets", "example")
	if err := os.MkdirAll(assetDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(assetDir, "image-001.png"), []byte("not a png"), 0o644); err != nil {
		t.Fatal(err)
	}
	markdownPath := filepath.Join(dataDir, "content", "clips", "example.md")
	originalMarkdown := "![diagram](assets/example/image-001.png)\n"
	if err := os.WriteFile(markdownPath, []byte(originalMarkdown), 0o644); err != nil {
		t.Fatal(err)
	}

	app := &App{dataDir: dataDir}
	err := app.processWebClipConversionJob(webClipConversionJob{
		MarkdownPath: "content/clips/example.md",
		AssetDir:     "content/clips/assets/example",
	}, 0)
	if err != nil {
		t.Fatalf("conversion job returned error: %v", err)
	}
	if _, err := os.Stat(filepath.Join(assetDir, "image-001.webp")); !os.IsNotExist(err) {
		t.Fatalf("webp should not be created on conversion failure, stat err=%v", err)
	}
	content, err := os.ReadFile(markdownPath)
	if err != nil {
		t.Fatal(err)
	}
	if string(content) != originalMarkdown {
		t.Fatalf("markdown should remain unchanged, got:\n%s", content)
	}
}

func writeTestPNG(path string) error {
	img := image.NewRGBA(image.Rect(0, 0, 1, 1))
	img.Set(0, 0, color.RGBA{R: 255, A: 255})
	file, err := os.Create(path)
	if err != nil {
		return err
	}
	defer file.Close()
	return png.Encode(file, img)
}

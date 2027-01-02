// Package preview renders editor previews and manages their custom CSS.
package preview

import (
	"fmt"
	"html"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	fm "karte/internal/frontmatter"

	karterenderer "github.com/kirimine170/KarteRenderer"
)

// Service uses optional App hooks for document policy and preview integration.
type Service struct {
	DataDir               string
	IsDecisionStoragePath func(string) bool
	// RenderExperiment can handle a Markdown document. A false handled result selects the default renderer.
	RenderExperiment func(currentPath, content string, frontMatter *fm.FrontMatter) (html string, handled bool, err error)
	// FinishHTML runs after image URLs are rewritten.
	FinishHTML func(html, markdownBody string, frontMatter *fm.FrontMatter, marp bool) string
	LogInfo    func(string)
	LogError   func(string)
}

func (s Service) finish(html, markdownBody string, frontMatter *fm.FrontMatter, marp bool) string {
	if s.FinishHTML != nil {
		return s.FinishHTML(html, markdownBody, frontMatter, marp)
	}
	return html
}

func (s Service) logInfo(message string) {
	if s.LogInfo != nil {
		s.LogInfo(message)
	}
}

func (s Service) logError(message string) {
	if s.LogError != nil {
		s.LogError(message)
	}
}

// EnableMarpInFrontMatter adds the explicit flag required by KarteRenderer to
// front matter that Karte recognized as Marp through legacy presentation
// fields. Keeping the original front matter intact ensures renderer options
// such as header, footer, pagination, aspect ratio, and theme are forwarded.
func EnableMarpInFrontMatter(content string) string {
	openingEnd := strings.IndexByte(content, '\n')
	if openingEnd == -1 {
		return content
	}

	lineEnding := "\n"
	if openingEnd > 0 && content[openingEnd-1] == '\r' {
		lineEnding = "\r\n"
	}
	openingEnd++
	return content[:openingEnd] + "marp: true" + lineEnding + content[openingEnd:]
}

// Render renders markdown content to HTML using currentPath as
// the base for document-relative assets such as Web Clip images.
func (s Service) Render(currentPath, content string) (string, error) {
	// Parse frontmatter to check if this is a Marp presentation
	frontMatter, markdownBody := fm.ParseFrontMatter(content)

	// Check if Marp mode is enabled
	// Marp mode is enabled if:
	// 1. marp: true is explicitly set
	// 2. or Marp-specific fields (header, footer, paginate) are present
	isMarpMode := false

	if frontMatter != nil {
		if frontMatter.Marp {
			isMarpMode = true
		}

		// Extract header, footer, paginate, aspectRatio, and marpTheme from Raw
		if frontMatter.Raw != nil {
			if _, ok := frontMatter.Raw["header"].(string); ok {
				isMarpMode = true // Header presence indicates Marp mode
			}
			if _, ok := frontMatter.Raw["footer"].(string); ok {
				isMarpMode = true // Footer presence indicates Marp mode
			}
			if _, ok := frontMatter.Raw["paginate"].(bool); ok {
				isMarpMode = true // Paginate presence indicates Marp mode
			}
		}
	}

	if isMarpMode {
		// Render as a Marp presentation through the extracted renderer module.
		rendererSource := content
		if !frontMatter.Marp {
			// Preserve Karte's legacy Marp detection for documents that use only
			// header/footer/paginate fields. KarteRenderer selects Marp from the
			// explicit flag, so add it without discarding the other metadata.
			rendererSource = EnableMarpInFrontMatter(content)
		}
		html, _, err := karterenderer.RenderString(s.DataDir, rendererSource)
		if err != nil {
			s.logError(fmt.Sprintf("PreviewMarkdown [Marp]: renderer failed: %v", err))
			return "", fmt.Errorf("failed to render Marp markdown: %w", err)
		}

		// Log HTML sample to debug image rendering
		if strings.Contains(html, "<img") {
			imgMatch := regexp.MustCompile(`<img[^>]+>`)
			imgs := imgMatch.FindAllString(html, 5)
			for i, img := range imgs {
				s.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: Found img tag %d: %s", i+1, img))
			}
		} else {
			s.logInfo("PreviewMarkdown [Marp]: No img tags found in HTML")
		}

		html = s.rewritePreviewImageSources(html, currentPath)

		return s.finish(html, markdownBody, frontMatter, true), nil
	}

	// Render unsaved editor content directly through KarteRenderer. The data
	// directory remains the trusted root for layouts and imports.
	// Experiment reports already resolve charts from the report folder.
	experiment := frontMatter != nil && frontMatter.Raw != nil && frontMatter.Raw["experiment_figures"] != nil
	if !experiment {
		content = resolveChartPathsFromDocument(s.DataDir, currentPath, content)
	}
	var html string
	var err error
	handled := false
	if s.RenderExperiment != nil {
		html, handled, err = s.RenderExperiment(currentPath, content, frontMatter)
	}
	if !handled {
		html, _, err = karterenderer.RenderString(s.DataDir, content)
		if err != nil && strings.Contains(content, "@chart(") {
			// A chart that cannot be drawn should not hide the rest of the note.
			if replaced, changed := replaceFailingCharts(s.DataDir, content); changed {
				if retry, _, retryErr := karterenderer.RenderString(s.DataDir, replaced); retryErr == nil {
					html, err = retry, nil
				}
			}
		}
	}
	if err != nil {
		s.logError(fmt.Sprintf("PreviewMarkdown: renderer failed: %v (root: %s)", err, s.DataDir))
		return "", fmt.Errorf("failed to render markdown: %w", err)
	}

	html = s.rewritePreviewImageSources(html, currentPath)

	return s.finish(html, markdownBody, frontMatter, false), nil
}

// ImageSource matches quoted src attributes in preview HTML.
var ImageSource = regexp.MustCompile(`(?i)(<img\b(?:[^"'<>]|"[^"]*"|'[^']*')*?\s+src\s*=\s*)(?:"([^"]*)"|'([^']*)')`)

func (s Service) rewritePreviewImageSources(htmlContent, currentPath string) string {
	return ImageSource.ReplaceAllStringFunc(htmlContent, func(match string) string {
		groups := ImageSource.FindStringSubmatch(match)
		source := groups[2] + groups[3]
		urlPath, ok := s.ResolveImageURL(html.UnescapeString(source), currentPath)
		if !ok {
			return match
		}
		return groups[1] + `"` + html.EscapeString(urlPath) + `"`
	})
}

func (s Service) ResolveImageURL(imagePath, currentPath string) (string, bool) {
	parsed, relPath := ImagePath(imagePath, currentPath)
	if parsed == nil || strings.HasPrefix(strings.TrimSpace(strings.ReplaceAll(imagePath, "\\", "/")), "/image/") {
		return "", false
	}
	absPath := filepath.Join(s.DataDir, filepath.FromSlash(relPath))
	if s.IsDecisionStoragePath != nil && s.IsDecisionStoragePath(absPath) {
		return "", false
	}
	if info, err := os.Stat(absPath); err != nil || info.IsDir() {
		return "", false
	}

	parsed.Path = "/image/" + relPath
	parsed.RawPath = ""
	return parsed.String(), true
}

// ImagePath resolves a local preview URL to its path under the data root.
func ImagePath(imagePath, currentPath string) (*url.URL, string) {
	imagePath = strings.TrimSpace(strings.ReplaceAll(imagePath, "\\", "/"))
	if imagePath == "" || strings.HasPrefix(imagePath, "#") || strings.HasPrefix(imagePath, "//") {
		return nil, ""
	}
	parsed, err := url.Parse(imagePath)
	if err != nil || parsed.Scheme != "" || parsed.Host != "" {
		return nil, ""
	}
	pathPart := strings.TrimPrefix(strings.ReplaceAll(parsed.Path, "\\", "/"), "/")
	var relPath string
	switch {
	case strings.HasPrefix(imagePath, "/image/"):
		relPath = strings.TrimPrefix(parsed.Path, "/image/")
	case strings.HasPrefix(pathPart, "data/image/"), strings.HasPrefix(pathPart, "content/"):
		relPath = pathPart
	case strings.HasPrefix(filepath.ToSlash(currentPath), "content/"):
		relPath = path.Join(path.Dir(filepath.ToSlash(currentPath)), pathPart)
	default:
		return nil, ""
	}
	if relPath == "." || relPath == ".." || strings.HasPrefix(relPath, "/") ||
		strings.HasPrefix(relPath, "../") || strings.Contains(relPath, "/../") {
		return nil, ""
	}
	return parsed, path.Clean(relPath)
}

func (s Service) customCSSPath() string {
	return filepath.Join(s.DataDir, "themes", "custom.css")
}

// GetCustomCSS returns the custom CSS contents for preview (empty if none)
func (s Service) GetCustomCSS() (string, error) {
	p := s.customCSSPath()
	b, err := os.ReadFile(p)
	if err != nil {
		if os.IsNotExist(err) {
			return "", nil
		}
		return "", fmt.Errorf("failed to read custom.css: %v", err)
	}
	return string(b), nil
}

// SetCustomCSS saves custom CSS to karte_data/themes/custom.css
func (s Service) SetCustomCSS(css string) error {
	dir := filepath.Join(s.DataDir, "themes")
	if err := os.MkdirAll(dir, 0755); err != nil {
		return fmt.Errorf("failed to ensure themes dir: %v", err)
	}
	p := s.customCSSPath()
	if err := os.WriteFile(p, []byte(css), 0644); err != nil {
		return fmt.Errorf("failed to write custom.css: %v", err)
	}
	s.logInfo(fmt.Sprintf("Saved custom CSS: %s (%d bytes)", p, len(css)))
	return nil
}

// ClearCustomCSS deletes custom.css if present
func (s Service) ClearCustomCSS() error {
	p := s.customCSSPath()
	if err := os.Remove(p); err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return fmt.Errorf("failed to remove custom.css: %v", err)
	}
	s.logInfo("Cleared custom CSS")
	return nil
}

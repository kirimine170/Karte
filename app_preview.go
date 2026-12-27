package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	fm "karte/internal/frontmatter"
	"karte/internal/personalsync"
	"karte/internal/preview"

	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"
)

// PreviewMarkdown renders markdown content to HTML.
func (a *App) PreviewMarkdown(content string) (string, error) {
	return a.PreviewMarkdownForPath("", content)
}

// PreviewMarkdownForPath renders markdown content to HTML using currentPath as
// the base for document-relative assets such as Web Clip images.
func (a *App) PreviewMarkdownForPath(currentPath, content string) (string, error) {
	if strings.HasPrefix(currentPath, personalsync.EditorPrefix) {
		// Synced text must not resolve workspace imports, layouts or assets.
		var html bytes.Buffer
		md := goldmark.New(goldmark.WithExtensions(extension.GFM))
		if err := md.Convert([]byte(content), &html); err != nil {
			return "", err
		}
		return html.String(), nil
	}
	return a.previewService().Render(currentPath, content)
}

func (a *App) previewService() preview.Service {
	return preview.Service{
		DataDir:               a.dataDir,
		IsDecisionStoragePath: a.isDecisionStoragePath,
		RenderExperiment:      a.tryExperimentPreview,
		FinishHTML:            a.finishPreviewHTML,
		LogInfo:               a.logInfo,
		LogError:              a.logError,
	}
}

func (a *App) tryExperimentPreview(currentPath, content string, frontMatter *fm.FrontMatter) (string, bool, error) {
	if frontMatter == nil || frontMatter.Raw[experimentFiguresKey] == nil {
		return "", false, nil
	}
	html, err := a.renderExperimentPreview(currentPath, content)
	return html, true, err
}

func enableMarpInFrontMatter(content string) string {
	return preview.EnableMarpInFrontMatter(content)
}

func (a *App) finishPreviewHTML(html, markdownBody string, frontMatter *fm.FrontMatter, marp bool) string {
	if marp {
		return a.addMarpWarnings(html, markdownBody, frontMatter.DocID)
	}
	return a.finishMarkdownPreview(html, markdownBody, frontMatter)
}

func (a *App) addMarpWarnings(html, markdownBody, sourceDocID string) string {
	a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: sourceDocID=%s", sourceDocID))

	// If we have a doc_id, check for pinned version references
	if sourceDocID != "" {
		// Get graph data to find edges
		graphData, err := a.GetGraphData()
		if err != nil {
			a.logError(fmt.Sprintf("PreviewMarkdown [Marp]: failed to get graph data: %v", err))
		} else {
			a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: got graph data with %d edges", len(graphData.Edges)))
			// Get the actual file path from doc_id using doc_map.json
			actualFilePath := ""
			docMapPath := filepath.Join(a.dataDir, ".mdsys", "doc_map.json")
			if docMapData, err := os.ReadFile(docMapPath); err == nil {
				var docMap map[string]string
				if err := json.Unmarshal(docMapData, &docMap); err == nil {
					if path, exists := docMap[sourceDocID]; exists {
						actualFilePath = path
						a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: found file path for doc_id %s: %s", sourceDocID, actualFilePath))
					} else {
						a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: no file path found for doc_id %s in doc_map", sourceDocID))
					}
				}
			}

			// Extract links from markdown body to build a mapping
			links := a.extractLinks(markdownBody)
			a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: extracted %d links from markdown", len(links)))
			// Create a map of target node IDs to original link targets for quick lookup
			targetIDToLinkTarget := make(map[string]string) // targetID -> original link target (e.g., "file.md")
			// Use actual file path if available, otherwise use content root
			currentFilePath := actualFilePath
			if currentFilePath == "" {
				currentFilePath = "content/"
			}
			for _, link := range links {
				if link.Kind == "wikilink" || link.Kind == "markdown_link" {
					// Resolve link target using the actual file path
					targetID := a.resolveLinkTarget(link, currentFilePath)
					if targetID != "" {
						targetIDToLinkTarget[targetID] = link.Target
						a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: mapped link %s -> targetID %s (from file %s)", link.Target, targetID, currentFilePath))
					} else {
						a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: failed to resolve link %s from file %s", link.Target, currentFilePath))
					}
				}
			}

			// Find edges that reference pinned versions and have been updated
			warningCount := 0
			for _, edge := range graphData.Edges {
				a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: checking edge: SourceDocID=%s, ToVersionMode=%s, TargetUpdated=%v", edge.SourceDocID, edge.ToVersionMode, edge.TargetUpdated))
				if edge.SourceDocID == sourceDocID && edge.ToVersionMode == "pinned" && edge.TargetUpdated {
					a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: found pinned updated edge: %s -> %s (TargetDocID: %s)", edge.Source, edge.Target, edge.TargetDocID))
					// This link references a pinned version that has been updated
					// Find the corresponding HTML link and add warning

					// Get the current target path from doc_map.json using TargetDocID (handles renames)
					targetPath := strings.TrimPrefix(edge.Target, "doc:/")
					if edge.TargetDocID != "" {
						// Try to get the current path from doc_map.json
						if docMapData, err := os.ReadFile(docMapPath); err == nil {
							var targetDocMap map[string]string
							if err := json.Unmarshal(docMapData, &targetDocMap); err == nil {
								if currentPath, exists := targetDocMap[edge.TargetDocID]; exists {
									// Use the current path from doc_map (handles renames)
									targetPath = strings.TrimPrefix(currentPath, "content/")
									a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: resolved target path from doc_map: %s -> %s (doc_id: %s)", edge.Target, targetPath, edge.TargetDocID))
								}
							}
						}
					}

					// Get the original link target from the markdown
					// Try both old and new target IDs
					originalLinkTarget := ""
					hasLink := false

					// First try with the edge.Target (might be old path after rename)
					if linkTarget, ok := targetIDToLinkTarget[edge.Target]; ok {
						originalLinkTarget = linkTarget
						hasLink = true
						a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: found original link target using edge.Target: %s -> %s", edge.Target, originalLinkTarget))
					} else if edge.TargetDocID != "" {
						// Try to find by constructing target ID from current path
						currentTargetID := "doc:/" + targetPath
						if linkTarget, ok := targetIDToLinkTarget[currentTargetID]; ok {
							originalLinkTarget = linkTarget
							hasLink = true
							a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: found original link target using current path: %s -> %s", currentTargetID, originalLinkTarget))
						} else {
							a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: no original link target found for %s or %s", edge.Target, currentTargetID))
						}
					} else {
						a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: no original link target found for %s", edge.Target))
					}

					// Build patterns to match the href attribute in HTML
					// The href might be the original link target, or a resolved path
					linkPatterns := []string{}
					if hasLink {
						// Add the original link target (e.g., "file.md" or "../file.md")
						linkPatterns = append(linkPatterns, regexp.QuoteMeta(originalLinkTarget))
						// Also try with .html extension
						if strings.HasSuffix(originalLinkTarget, ".md") {
							linkPatterns = append(linkPatterns, regexp.QuoteMeta(strings.TrimSuffix(originalLinkTarget, ".md")+".html"))
						}
					}
					// Add the resolved target path
					linkPatterns = append(linkPatterns, regexp.QuoteMeta(targetPath))
					if strings.HasSuffix(targetPath, ".md") {
						linkPatterns = append(linkPatterns, regexp.QuoteMeta(strings.TrimSuffix(targetPath, ".md")+".html"))
					}
					// Also try with leading slash
					linkPatterns = append(linkPatterns, regexp.QuoteMeta("/"+targetPath))
					if strings.HasSuffix(targetPath, ".md") {
						linkPatterns = append(linkPatterns, regexp.QuoteMeta("/"+strings.TrimSuffix(targetPath, ".md")+".html"))
					}

					// Also add URL-encoded versions of patterns for multibyte characters
					urlEncodedPatterns := []string{}
					for _, pattern := range linkPatterns {
						urlEncodedPatterns = append(urlEncodedPatterns, pattern)
						// Add URL-encoded version (for multibyte characters)
						// Remove regex escaping first, then URL encode, then re-escape for regex
						unescaped := strings.ReplaceAll(pattern, "\\", "")
						urlEncoded := url.QueryEscape(unescaped)
						if urlEncoded != unescaped {
							urlEncodedPatterns = append(urlEncodedPatterns, regexp.QuoteMeta(urlEncoded))
						}
					}
					linkPatterns = urlEncodedPatterns

					a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: trying %d patterns to match link (including URL-encoded)", len(linkPatterns)))

					// Match <a> tags that link to this target and add warning
					// Use a map to track which links already have warnings to avoid duplicates
					warnedLinks := make(map[string]bool)
					for _, pattern := range linkPatterns {
						// Match <a> tag with href containing the pattern, but not already containing the warning
						linkRegex := regexp.MustCompile(`(<a[^>]+href=["']([^"']*` + pattern + `[^"']*)["'][^>]*>.*?</a>)`)
						html = linkRegex.ReplaceAllStringFunc(html, func(match string) string {
							// Check if warning already added to this link
							if strings.Contains(match, "version-warning") {
								return match
							}
							// Extract href to check if we've already warned for this link
							hrefMatch := regexp.MustCompile(`href=["']([^"']+)["']`)
							if hrefSubmatch := hrefMatch.FindStringSubmatch(match); len(hrefSubmatch) > 1 {
								href := hrefSubmatch[1]
								if warnedLinks[href] {
									// Already warned for this href, skip
									return match
								}
								warnedLinks[href] = true
							}
							// Add warning after the closing </a> tag
							// Create warning HTML with update button for this specific edge
							warningHTML := fmt.Sprintf(
								`<span class="version-warning" style="color: #ff6b6b; font-size: 0.9em; margin-left: 0.5em;">⚠️ 古いバージョンを参照しています <button class="update-to-latest-btn" data-source-doc-id="%s" data-target-doc-id="%s" style="margin-left: 0.5em; padding: 2px 8px; font-size: 0.85em; background: #4CAF50; color: white; border: none; border-radius: 3px; cursor: pointer;" onclick="updateLinkToLatest(this)">最新版に更新</button></span>`,
								edge.SourceDocID, edge.TargetDocID)
							warningCount++
							a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: added warning to link matching pattern: %s", pattern))
							return match + warningHTML
						})
					}
				}
			}
			if warningCount > 0 {
				a.logInfo(fmt.Sprintf("PreviewMarkdown [Marp]: added %d warnings total", warningCount))
			} else {
				a.logInfo("PreviewMarkdown [Marp]: no warnings added (no matching edges or links)")
			}
		}
	}
	return html
}

func (a *App) finishMarkdownPreview(html, markdownBody string, frontMatter *fm.FrontMatter) string {
	// Check for pinned version references and add warnings
	// Extract doc_id from frontmatter
	sourceDocID := ""
	if frontMatter != nil {
		sourceDocID = frontMatter.DocID
	}
	a.logInfo(fmt.Sprintf("PreviewMarkdown: sourceDocID=%s", sourceDocID))

	// If we have a doc_id, check for pinned version references
	if sourceDocID != "" {
		// Get graph data to find edges
		graphData, err := a.GetGraphData()
		if err != nil {
			a.logError(fmt.Sprintf("PreviewMarkdown: failed to get graph data: %v", err))
		} else {
			a.logInfo(fmt.Sprintf("PreviewMarkdown: got graph data with %d edges", len(graphData.Edges)))
			// Get the actual file path from doc_id using doc_map.json
			actualFilePath := ""
			docMapPath := filepath.Join(a.dataDir, ".mdsys", "doc_map.json")
			if docMapData, err := os.ReadFile(docMapPath); err == nil {
				var docMap map[string]string
				if err := json.Unmarshal(docMapData, &docMap); err == nil {
					if path, exists := docMap[sourceDocID]; exists {
						actualFilePath = path
						a.logInfo(fmt.Sprintf("PreviewMarkdown: found file path for doc_id %s: %s", sourceDocID, actualFilePath))
					} else {
						a.logInfo(fmt.Sprintf("PreviewMarkdown: no file path found for doc_id %s in doc_map", sourceDocID))
					}
				}
			}

			// Extract links from markdown body to build a mapping
			links := a.extractLinks(markdownBody)
			a.logInfo(fmt.Sprintf("PreviewMarkdown: extracted %d links from markdown", len(links)))
			// Create a map of target node IDs to original link targets for quick lookup
			targetIDToLinkTarget := make(map[string]string) // targetID -> original link target (e.g., "file.md")
			// Use actual file path if available, otherwise use content root
			currentFilePath := actualFilePath
			if currentFilePath == "" {
				currentFilePath = "content/"
			}
			for _, link := range links {
				if link.Kind == "wikilink" || link.Kind == "markdown_link" {
					// Resolve link target using the actual file path
					targetID := a.resolveLinkTarget(link, currentFilePath)
					if targetID != "" {
						targetIDToLinkTarget[targetID] = link.Target
						a.logInfo(fmt.Sprintf("PreviewMarkdown: mapped link %s -> targetID %s (from file %s)", link.Target, targetID, currentFilePath))
					} else {
						a.logInfo(fmt.Sprintf("PreviewMarkdown: failed to resolve link %s from file %s", link.Target, currentFilePath))
					}
				}
			}

			// Find edges that reference pinned versions and have been updated
			warningCount := 0
			for _, edge := range graphData.Edges {
				a.logInfo(fmt.Sprintf("PreviewMarkdown: checking edge: SourceDocID=%s, ToVersionMode=%s, TargetUpdated=%v", edge.SourceDocID, edge.ToVersionMode, edge.TargetUpdated))
				if edge.SourceDocID == sourceDocID && edge.ToVersionMode == "pinned" && edge.TargetUpdated {
					a.logInfo(fmt.Sprintf("PreviewMarkdown: found pinned updated edge: %s -> %s (TargetDocID: %s)", edge.Source, edge.Target, edge.TargetDocID))
					// This link references a pinned version that has been updated
					// Find the corresponding HTML link and add warning

					// Get the current target path from doc_map.json using TargetDocID (handles renames)
					targetPath := strings.TrimPrefix(edge.Target, "doc:/")
					if edge.TargetDocID != "" {
						// Try to get the current path from doc_map.json
						if docMapData, err := os.ReadFile(docMapPath); err == nil {
							var targetDocMap map[string]string
							if err := json.Unmarshal(docMapData, &targetDocMap); err == nil {
								if currentPath, exists := targetDocMap[edge.TargetDocID]; exists {
									// Use the current path from doc_map (handles renames)
									targetPath = strings.TrimPrefix(currentPath, "content/")
									a.logInfo(fmt.Sprintf("PreviewMarkdown: resolved target path from doc_map: %s -> %s (doc_id: %s)", edge.Target, targetPath, edge.TargetDocID))
								}
							}
						}
					}

					// Get the original link target from the markdown
					// Try both old and new target IDs
					originalLinkTarget := ""
					hasLink := false

					// First try with the edge.Target (might be old path after rename)
					if linkTarget, ok := targetIDToLinkTarget[edge.Target]; ok {
						originalLinkTarget = linkTarget
						hasLink = true
						a.logInfo(fmt.Sprintf("PreviewMarkdown: found original link target using edge.Target: %s -> %s", edge.Target, originalLinkTarget))
					} else if edge.TargetDocID != "" {
						// Try to find by constructing target ID from current path
						currentTargetID := "doc:/" + targetPath
						if linkTarget, ok := targetIDToLinkTarget[currentTargetID]; ok {
							originalLinkTarget = linkTarget
							hasLink = true
							a.logInfo(fmt.Sprintf("PreviewMarkdown: found original link target using current path: %s -> %s", currentTargetID, originalLinkTarget))
						} else {
							a.logInfo(fmt.Sprintf("PreviewMarkdown: no original link target found for %s or %s", edge.Target, currentTargetID))
						}
					} else {
						a.logInfo(fmt.Sprintf("PreviewMarkdown: no original link target found for %s", edge.Target))
					}

					// Build patterns to match the href attribute in HTML
					// The href might be the original link target, or a resolved path
					linkPatterns := []string{}
					if hasLink {
						// Add the original link target (e.g., "file.md" or "../file.md")
						linkPatterns = append(linkPatterns, regexp.QuoteMeta(originalLinkTarget))
						// Also try with .html extension
						if strings.HasSuffix(originalLinkTarget, ".md") {
							linkPatterns = append(linkPatterns, regexp.QuoteMeta(strings.TrimSuffix(originalLinkTarget, ".md")+".html"))
						}
					}
					// Add the resolved target path
					linkPatterns = append(linkPatterns, regexp.QuoteMeta(targetPath))
					if strings.HasSuffix(targetPath, ".md") {
						linkPatterns = append(linkPatterns, regexp.QuoteMeta(strings.TrimSuffix(targetPath, ".md")+".html"))
					}
					// Also try with leading slash
					linkPatterns = append(linkPatterns, regexp.QuoteMeta("/"+targetPath))
					if strings.HasSuffix(targetPath, ".md") {
						linkPatterns = append(linkPatterns, regexp.QuoteMeta("/"+strings.TrimSuffix(targetPath, ".md")+".html"))
					}

					// Also add URL-encoded versions of patterns for multibyte characters
					urlEncodedPatterns := []string{}
					for _, pattern := range linkPatterns {
						urlEncodedPatterns = append(urlEncodedPatterns, pattern)
						// Add URL-encoded version (for multibyte characters)
						// Remove regex escaping first, then URL encode, then re-escape for regex
						unescaped := strings.ReplaceAll(pattern, "\\", "")
						urlEncoded := url.QueryEscape(unescaped)
						if urlEncoded != unescaped {
							urlEncodedPatterns = append(urlEncodedPatterns, regexp.QuoteMeta(urlEncoded))
						}
					}
					linkPatterns = urlEncodedPatterns

					a.logInfo(fmt.Sprintf("PreviewMarkdown: trying %d patterns to match link (including URL-encoded)", len(linkPatterns)))
					// Debug: log first few patterns
					if len(linkPatterns) > 0 {
						maxLog := 3
						if len(linkPatterns) < maxLog {
							maxLog = len(linkPatterns)
						}
						for i := 0; i < maxLog; i++ {
							a.logInfo(fmt.Sprintf("PreviewMarkdown: pattern %d: %s", i+1, linkPatterns[i]))
						}
					}

					// Debug: extract all href attributes from HTML to see what we're matching against
					hrefRegex := regexp.MustCompile(`href=["']([^"']+)["']`)
					allHrefs := hrefRegex.FindAllStringSubmatch(html, -1)
					a.logInfo(fmt.Sprintf("PreviewMarkdown: found %d href attributes in HTML", len(allHrefs)))
					if len(allHrefs) > 0 {
						maxLog := 3
						if len(allHrefs) < maxLog {
							maxLog = len(allHrefs)
						}
						for i := 0; i < maxLog; i++ {
							if len(allHrefs[i]) > 1 {
								a.logInfo(fmt.Sprintf("PreviewMarkdown: href %d: %s", i+1, allHrefs[i][1]))
							}
						}
					}

					// Match <a> tags that link to this target and add warning
					// Use a map to track which links already have warnings to avoid duplicates
					warnedLinks := make(map[string]bool)
					for _, pattern := range linkPatterns {
						// Match <a> tag with href containing the pattern, but not already containing the warning
						linkRegex := regexp.MustCompile(`(<a[^>]+href=["']([^"']*` + pattern + `[^"']*)["'][^>]*>.*?</a>)`)
						html = linkRegex.ReplaceAllStringFunc(html, func(match string) string {
							// Check if warning already added to this link
							if strings.Contains(match, "version-warning") {
								return match
							}
							// Extract href to check if we've already warned for this link
							hrefMatch := regexp.MustCompile(`href=["']([^"']+)["']`)
							if hrefSubmatch := hrefMatch.FindStringSubmatch(match); len(hrefSubmatch) > 1 {
								href := hrefSubmatch[1]
								if warnedLinks[href] {
									// Already warned for this href, skip
									return match
								}
								warnedLinks[href] = true
							}
							// Add warning after the closing </a> tag
							// Create warning HTML with update button for this specific edge
							warningHTML := fmt.Sprintf(
								`<span class="version-warning" style="color: #ff6b6b; font-size: 0.9em; margin-left: 0.5em;">⚠️ 古いバージョンを参照しています <button class="update-to-latest-btn" data-source-doc-id="%s" data-target-doc-id="%s" style="margin-left: 0.5em; padding: 2px 8px; font-size: 0.85em; background: #4CAF50; color: white; border: none; border-radius: 3px; cursor: pointer;" onclick="updateLinkToLatest(this)">最新版に更新</button></span>`,
								edge.SourceDocID, edge.TargetDocID)
							warningCount++
							a.logInfo(fmt.Sprintf("PreviewMarkdown: added warning to link matching pattern: %s", pattern))
							return match + warningHTML
						})
					}
				}
			}
			if warningCount > 0 {
				a.logInfo(fmt.Sprintf("PreviewMarkdown: added %d warnings total", warningCount))
			} else {
				a.logInfo("PreviewMarkdown: no warnings added (no matching edges or links)")
			}
		}
	} else {
		a.logInfo("PreviewMarkdown: no sourceDocID, skipping version warning check")
	}

	// Debug: log a sample of the generated HTML to check for KaTeX processing
	if strings.Contains(html, "katex-inline") || strings.Contains(html, "katex-block") {
		// Extract a sample of KaTeX content
		inlineMatch := regexp.MustCompile(`<span class="katex-inline">([^<]+)</span>`)
		blockMatch := regexp.MustCompile(`<div class="katex-block">([^<]+)</div>`)
		if m := inlineMatch.FindStringSubmatch(html); len(m) > 1 {
			a.logInfo(fmt.Sprintf("PreviewMarkdown: Found inline math in HTML: %q", m[1]))
		}
		if m := blockMatch.FindStringSubmatch(html); len(m) > 1 {
			// Limit length to avoid huge logs
			sample := m[1]
			if len(sample) > 100 {
				sample = sample[:100] + "..."
			}
			a.logInfo(fmt.Sprintf("PreviewMarkdown: Found block math in HTML: %q", sample))
		}
	}

	html = a.applyPrintoutConfigToPreviewHTML(html, frontMatter)

	return html
}

func (a *App) resolvePreviewImageURL(imagePath, currentPath string) (string, bool) {
	return a.previewService().ResolveImageURL(imagePath, currentPath)
}

// GetCustomCSS returns the custom CSS contents for preview (empty if none).
func (a *App) GetCustomCSS() (string, error) {
	return a.previewService().GetCustomCSS()
}

// SetCustomCSS saves custom CSS to karte_data/themes/custom.css.
func (a *App) SetCustomCSS(css string) error {
	return a.previewService().SetCustomCSS(css)
}

// ClearCustomCSS deletes custom.css if present.
func (a *App) ClearCustomCSS() error {
	return a.previewService().ClearCustomCSS()
}

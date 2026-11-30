package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
	"karte/internal/docid"
	"karte/internal/ephyrecordsv2"
	fm "karte/internal/frontmatter"
	gitvcs "karte/internal/git"
	"karte/internal/markdown"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// GetFileList returns a list of markdown files in the content directory
func (a *App) GetFileList() []FileItem {
	var files []FileItem
	contentDir := filepath.Join(a.dataDir, "content")

	a.logInfo(fmt.Sprintf("GetFileList: contentDir=%s", contentDir))

	// Check if content directory exists
	if _, err := os.Stat(contentDir); os.IsNotExist(err) {
		a.logError(fmt.Sprintf("Content directory does not exist: %s", contentDir))
		return []FileItem{}
	}

	service, serviceErr := ephyrecordsv2.New(a.dataDir, a.ephyV2ConfigRoot)
	if serviceErr != nil {
		return []FileItem{}
	}
	var managed map[string]bool
	if err := canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error { var err error; managed, err = canonical.ManagedPaths(w); return err }); err != nil {
		return []FileItem{}
	}
	err := filepath.Walk(contentDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			a.logError(fmt.Sprintf("Error walking path %s: %v", p, err))
			return nil
		}
		if rel, err := filepath.Rel(a.dataDir, p); err == nil && decisionlog.IsPath(rel) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if info.IsDir() || (info.Mode()&os.ModeSymlink != 0 && a.isDecisionStoragePath(p)) {
			return nil
		}
		lowerName := strings.ToLower(info.Name())
		isMarkdown := strings.HasSuffix(lowerName, ".md")
		isPdf := strings.HasSuffix(lowerName, ".pdf")
		if isMarkdown || isPdf {
			// Generate path relative to dataDir so that it starts with "content/..."
			rel, err := filepath.Rel(a.dataDir, p)
			if err != nil {
				a.logError(fmt.Sprintf("Failed to get relative path for %s: %v", p, err))
				return nil
			}
			title := info.Name()
			searchText := title

			// Try to extract title from frontmatter for markdown files
			if isMarkdown {
				if b, err := os.ReadFile(p); err == nil {
					content := string(b)
					if canonical.IsRecordPath(rel, b, managed) {
						authorized := false
						err := canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error {
							handled, text, err := service.LoadHuman(w, rel)
							if err == nil && handled {
								authorized = true
								content = text
							}
							return err
						})
						if err != nil || !authorized {
							return nil
						}
					}

					title = fm.ExtractTitle(content, title)
					searchText = content
				} else {
					a.logError(fmt.Sprintf("Failed to read file %s: %v", p, err))
					// Continue with filename as title if read fails
				}
			} else if isPdf {
				// For PDF files, use filename without extension as title
				title = strings.TrimSuffix(title, filepath.Ext(title))
			}
			fileItem := FileItem{
				Path:       filepath.ToSlash(rel),
				Title:      title,
				ModTime:    info.ModTime(),
				SearchText: searchText,
			}
			files = append(files, fileItem)
			a.logInfo(fmt.Sprintf("Found file: %s -> %s", fileItem.Path, fileItem.Title))
		}
		return nil
	})

	if err != nil {
		a.logError(fmt.Sprintf("Error walking content directory: %v", err))
		return []FileItem{}
	}

	a.logInfo(fmt.Sprintf("GetFileList completed: Found %d files (markdown and PDF)", len(files)))
	if len(files) > 0 {
		a.logInfo(fmt.Sprintf("First file: %s", files[0].Path))
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files
}

// CreateNewFile creates a new markdown file in the content directory
func (a *App) CreateNewFile(filename string) (bool, error) {
	if filename == "" {
		return false, fmt.Errorf("filename cannot be empty")
	}

	// Ensure filename has .md extension
	if !strings.HasSuffix(filename, ".md") {
		filename += ".md"
	}

	// Validate filename (no path separators)
	if strings.Contains(filename, "/") || strings.Contains(filename, "\\") {
		return false, fmt.Errorf("filename cannot contain path separators")
	}

	filePath := filepath.Join(a.dataDir, "content", filename)

	// Check if file already exists
	if _, err := os.Stat(filePath); err == nil {
		return false, fmt.Errorf("file already exists: %s", filename)
	}

	// Create default content
	defaultContent := fmt.Sprintf("# %s\n\nStart writing your content here...\n", strings.TrimSuffix(filename, ".md"))

	// Ensure directory exists and write the file
	if err := os.MkdirAll(filepath.Dir(filePath), 0755); err != nil {
		return false, fmt.Errorf("failed to prepare directory: %v", err)
	}
	if err := os.WriteFile(filePath, []byte(defaultContent), 0644); err != nil {
		return false, fmt.Errorf("failed to create file: %v", err)
	}

	a.logInfo(fmt.Sprintf("Created new file: %s", filePath))
	return true, nil
}

// LoadFile loads the content of a markdown file
// For PDF files, returns an empty string since PDFs are not editable
func (a *App) LoadFile(path string) (string, error) {
	a.logPrivate(fmt.Sprintf("LoadFile called with path: %s", path))

	absPath, ok := a.resolveContentPath(path)
	if !ok {
		a.logError("file path is invalid")
		return "", fmt.Errorf("invalid path: %s", path)
	}

	a.logPrivate(fmt.Sprintf("Resolved path: %s", absPath))

	// Check if this is a PDF file
	if strings.HasSuffix(strings.ToLower(path), ".pdf") {
		a.logInfo("PDF file detected，returning empty content")
		return "", nil
	}

	var contentStr string
	err := canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error {
		relative, err := a.canonicalContentRelative(absPath)
		if err != nil {
			return err
		}
		service, err := ephyrecordsv2.New(a.dataDir, a.ephyV2ConfigRoot)
		if err != nil {
			return err
		}
		handled, text, err := service.LoadHuman(w, relative)
		if handled || err != nil {
			contentStr = text
			return err
		}
		data, err := w.Read(relative)
		if err != nil {
			return err
		}
		paths, err := canonical.ManagedPaths(w)
		if err != nil {
			return err
		}
		if canonical.IsRecordPath(relative, data, paths) {
			return fmt.Errorf("unmanaged_v2_record")
		}
		contentStr = string(data)
		normalized, _, err := a.ensureDocID(contentStr)
		if err != nil {
			return err
		}
		if normalized != contentStr {
			expected := canonical.Hash(data)
			mode, err := w.Permissions(relative)
			if err != nil {
				return err
			}
			if err := w.WriteCAS(relative, &expected, []byte(normalized), mode); err != nil {
				return err
			}
			contentStr = normalized
		}
		return nil
	})
	if err != nil {
		return "", err
	}

	a.logInfo(fmt.Sprintf("Successfully loaded file (content length: %d)", len(contentStr)))
	return contentStr, nil
}

// SaveFile saves content to a markdown file
// saveFileBeforeReplace is a fault-injection seam at the atomic commit boundary．
var saveFileBeforeReplace func(string) error

func (a *App) SaveFile(path, content string) error {
	return a.saveFile(path, content, nil)
}

func (a *App) saveFile(path, content string, assets []string) error {
	absPath, ok := a.resolveContentPath(path)
	if !ok {
		return fmt.Errorf("invalid path: %s", path)
	}
	relative, err := a.canonicalContentRelative(absPath)
	if err != nil {
		return err
	}
	var oldHash, newHash string
	managed := false
	err = canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error {
		w.BeforeReplace = saveFileBeforeReplace
		service, err := ephyrecordsv2.New(a.dataDir, a.ephyV2ConfigRoot)
		if err != nil {
			return err
		}
		handled, err := service.SaveHuman(w, relative, []byte(content))
		if handled || err != nil {
			managed = handled
			return err
		}
		paths, err := canonical.ManagedPaths(w)
		if err != nil {
			return err
		}
		if canonical.IsRecordPath(relative, []byte(content), paths) {
			return fmt.Errorf("unmanaged_v2_record")
		}
		expected, err := w.CurrentHash(relative)
		if err != nil {
			return err
		}
		if expected != nil {
			oldHash = *expected
		}
		normalized, _, err := a.ensureDocID(content)
		if err != nil {
			return err
		}
		frontMatter, body := fm.ParseFrontMatter(normalized)
		if frontMatter != nil {
			content = fm.FormatFrontMatter(frontMatter) + body
		} else {
			content = normalized
		}
		if a.vcs != nil {
			conflict, err := gitvcs.DetectConflictWithContent(a.vcs, a.dataDir, filepath.ToSlash(relative), content)
			if err != nil {
				return err
			}
			if conflict != nil {
				if conflict.Severity == gitvcs.ConflictCritical {
					if a.ctx != nil {
						runtime.EventsEmit(a.ctx, "conflict-detected", conflict)
					}
					return fmt.Errorf("conflict detected: existing content preserved")
				}
				merged, severity, err := gitvcs.AutoMergeMarkdown(conflict.BaseContent, content, conflict.RemoteContent)
				if err != nil || severity == gitvcs.ConflictCritical {
					if a.ctx != nil {
						runtime.EventsEmit(a.ctx, "conflict-detected", conflict)
					}
					return fmt.Errorf("conflict detected: existing content preserved")
				}
				content = merged
			}
		}
		mode := os.FileMode(0644)
		if expected != nil {
			mode, err = w.Permissions(relative)
			if err != nil {
				return err
			}
		}
		if err = w.WriteCAS(relative, expected, []byte(content), mode); err != nil {
			return err
		}
		newHash = canonical.Hash([]byte(content))
		return nil
	})
	if err != nil {
		return err
	}
	if !managed {
		if a.vcs != nil && oldHash != newHash {
			paths := append([]string{filepath.ToSlash(relative)}, assets...)
			if err := a.vcs.CommitFiles(fmt.Sprintf("Update: %s", path), paths...); err != nil {
				a.logError(fmt.Sprintf("Failed to commit file to git: %v", err))
			}
		}
		if err := a.BuildSite(); err != nil {
			a.logError(fmt.Sprintf("Failed to build site after save: %v", err))
		}
	}
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, "file-changed", path)
	}
	return nil
}

// createBackup creates a backup of the file before conflict resolution
func (a *App) createBackup(path, content string) error {
	backupDir := filepath.Join(a.dataDir, ".backups")
	if err := os.MkdirAll(backupDir, 0755); err != nil {
		return fmt.Errorf("failed to create backup directory: %v", err)
	}

	timestamp := time.Now().Format("20060102_150405")
	safePath := strings.ReplaceAll(path, "/", "_")
	backupPath := filepath.Join(backupDir, fmt.Sprintf("%s_%s.md", safePath, timestamp))

	if err := os.WriteFile(backupPath, []byte(content), 0644); err != nil {
		return fmt.Errorf("failed to write backup: %v", err)
	}

	a.logInfo(fmt.Sprintf("Created backup: %s", backupPath))
	return nil
}

// ensureDocID ensures that the content has a doc_id in frontmatter, generating one if needed
// Returns the content with doc_id and the doc_id value
func (a *App) ensureDocID(content string) (string, string, error) {
	frontMatter, body := fm.ParseFrontMatter(content)

	var docID string
	if frontMatter != nil {
		docID = frontMatter.DocID
	}

	// If doc_id doesn't exist, generate one
	if docID == "" {
		// Ensure .mdsys directory exists
		mdsysDir := filepath.Join(a.dataDir, ".mdsys")
		if err := os.MkdirAll(mdsysDir, 0755); err != nil {
			return "", "", fmt.Errorf("failed to create .mdsys directory: %v", err)
		}

		seqFile := filepath.Join(mdsysDir, "doc_seq.json")
		newDocID, err := docid.GenerateDocID(seqFile)
		if err != nil {
			return "", "", fmt.Errorf("failed to generate doc_id: %v", err)
		}
		docID = newDocID

		// Create frontmatter if it doesn't exist
		if frontMatter == nil {
			frontMatter = &fm.FrontMatter{}
		}
		frontMatter.DocID = docID

		// Reconstruct content with new frontmatter
		formattedFM := fm.FormatFrontMatter(frontMatter)
		content = formattedFM + body
	}

	return content, docID, nil
}

// ResolveConflict resolves a file conflict using the specified strategy
func (a *App) ResolveConflict(path, strategy string) error {
	absPath, ok := a.resolveContentPath(path)
	if !ok {
		return fmt.Errorf("invalid path: %s", path)
	}

	if a.vcs == nil {
		return fmt.Errorf("git repository not initialized")
	}

	relPath, err := filepath.Rel(a.dataDir, absPath)
	if err != nil {
		return fmt.Errorf("failed to get relative path: %v", err)
	}

	// Get conflict info
	conflict, err := gitvcs.DetectConflict(a.vcs, a.dataDir, relPath)
	if err != nil {
		return fmt.Errorf("failed to detect conflict: %v", err)
	}
	if conflict == nil {
		return nil // No conflict
	}

	var resolvedContent string
	switch strategy {
	case "local":
		// Use local version
		resolvedContent = conflict.LocalContent
	case "remote":
		// Use remote version
		resolvedContent = conflict.RemoteContent
	case "merge":
		// Try to merge
		merged, _, err := gitvcs.AutoMergeMarkdown(conflict.BaseContent, conflict.LocalContent, conflict.RemoteContent)
		if err != nil {
			return fmt.Errorf("auto-merge failed: %v", err)
		}
		resolvedContent = merged
	default:
		return fmt.Errorf("unknown strategy: %s", strategy)
	}

	// Save resolved content
	if err := os.WriteFile(absPath, []byte(resolvedContent), 0644); err != nil {
		return fmt.Errorf("failed to write resolved file: %v", err)
	}

	// Commit the resolution
	commitMessage := fmt.Sprintf("Resolve conflict: %s (strategy: %s)", path, strategy)
	if err := a.vcs.CommitFile(relPath, commitMessage); err != nil {
		a.logError(fmt.Sprintf("Failed to commit conflict resolution: %v", err))
	}

	a.logInfo(fmt.Sprintf("Resolved conflict for %s using strategy: %s", path, strategy))
	return nil
}

func (a *App) canonicalContentRelative(absPath string) (string, error) {
	root, err := filepath.EvalSymlinks(a.dataDir)
	if err != nil {
		return "", err
	}
	relative, err := filepath.Rel(root, absPath)
	if err != nil || !filepath.IsLocal(relative) {
		return "", fmt.Errorf("invalid content path")
	}
	return relative, nil
}

// resolveContentPath safely resolves a content path
func (a *App) resolveContentPath(rel string) (string, bool) {
	rel = filepath.ToSlash(rel)
	if strings.HasPrefix(rel, "/") || rel != filepath.ToSlash(filepath.Clean(filepath.FromSlash(rel))) {
		return "", false
	}
	if !strings.HasPrefix(rel, "content/") || decisionlog.IsPath(rel) {
		return "", false
	}
	abs := filepath.Join(a.dataDir, filepath.FromSlash(rel))
	canonical, err := resolvePathThroughExistingAncestors(abs)
	if err != nil {
		return "", false
	}
	contentRoot, err := filepath.EvalSymlinks(filepath.Join(a.dataDir, "content"))
	if err != nil {
		return "", false
	}
	relToContent, err := filepath.Rel(contentRoot, canonical)
	if err != nil {
		return "", false
	}
	if filepath.IsAbs(relToContent) {
		return "", false
	}
	slashRel := filepath.ToSlash(relToContent)
	if slashRel == ".." || strings.HasPrefix(slashRel, "../") || decisionlog.IsPath("content/"+slashRel) {
		return "", false
	}
	return canonical, true
}

func resolvePathThroughExistingAncestors(candidate string) (string, error) {
	abs, err := filepath.Abs(candidate)
	if err != nil {
		return "", err
	}
	existing := abs
	for {
		if _, statErr := os.Lstat(existing); statErr == nil {
			break
		} else if !os.IsNotExist(statErr) {
			return "", statErr
		}
		parent := filepath.Dir(existing)
		if parent == existing {
			return "", fmt.Errorf("no existing path ancestor")
		}
		existing = parent
	}
	resolved, err := filepath.EvalSymlinks(existing)
	if err != nil {
		return "", err
	}
	remainder, err := filepath.Rel(existing, abs)
	if err != nil {
		return "", err
	}
	return filepath.Join(resolved, remainder), nil
}

func copyFile(src, dst string) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()

	out, err := os.OpenFile(dst, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return err
	}
	defer out.Close()

	if _, err := io.Copy(out, in); err != nil {
		return err
	}
	return out.Sync()
}

// RenameFile renames a markdown file and updates all references to it
func (a *App) RenameFile(oldPath, newPath string) error {
	// Validate paths
	oldAbsPath, ok := a.resolveContentPath(oldPath)
	if !ok {
		return fmt.Errorf("invalid old path: %s", oldPath)
	}

	newAbsPath, ok := a.resolveContentPath(newPath)
	if !ok {
		return fmt.Errorf("invalid new path: %s", newPath)
	}

	// Check if old file exists
	if _, err := os.Stat(oldAbsPath); os.IsNotExist(err) {
		return fmt.Errorf("file does not exist: %s", oldPath)
	}

	// Check if new file already exists
	if _, err := os.Stat(newAbsPath); err == nil {
		return fmt.Errorf("target file already exists: %s", newPath)
	}

	// Read old file to get doc_id
	oldContent, err := os.ReadFile(oldAbsPath)
	if err != nil {
		return fmt.Errorf("failed to read old file: %v", err)
	}

	frontMatter, _ := fm.ParseFrontMatter(string(oldContent))
	if frontMatter == nil || frontMatter.DocID == "" {
		return fmt.Errorf("file does not have doc_id: %s", oldPath)
	}

	docID := frontMatter.DocID
	a.logInfo(fmt.Sprintf("Renaming file %s -> %s (doc_id: %s)", oldPath, newPath, docID))

	// Ensure new directory exists
	if err := os.MkdirAll(filepath.Dir(newAbsPath), 0755); err != nil {
		return fmt.Errorf("failed to create directory: %v", err)
	}

	metadata, hasFigures := frontMatter.Raw[experimentFiguresKey]
	var assets []string
	if hasFigures && filepath.Dir(oldAbsPath) != filepath.Dir(newAbsPath) {
		assets, err = a.moveExperimentReport(filepath.ToSlash(oldPath), filepath.ToSlash(newPath), oldAbsPath, newAbsPath, oldContent, metadata)
	} else {
		err = os.Rename(oldAbsPath, newAbsPath)
	}
	if err != nil {
		return fmt.Errorf("failed to rename file: %v", err)
	}

	// Update doc_map.json
	docMapPath := filepath.Join(a.dataDir, ".mdsys", "doc_map.json")
	docMap := make(map[string]string)

	// Read existing mapping
	if data, err := os.ReadFile(docMapPath); err == nil {
		if err := json.Unmarshal(data, &docMap); err != nil {
			a.logError(fmt.Sprintf("Failed to parse doc_map.json: %v", err))
			docMap = make(map[string]string)
		}
	}

	// Update mapping (doc_id -> content path)
	oldContentPath := filepath.ToSlash(oldPath)
	newContentPath := filepath.ToSlash(newPath)
	docMap[docID] = newContentPath
	a.logInfo(fmt.Sprintf("Updated doc_map: %s -> %s", docID, newContentPath))

	// Save mapping
	if docMapJSON, err := json.MarshalIndent(docMap, "", "  "); err == nil {
		if err := os.WriteFile(docMapPath, docMapJSON, 0644); err != nil {
			a.logError(fmt.Sprintf("Failed to write doc_map.json: %v", err))
		}
	}

	// Collect files that reference this document based on links.json (doc_id ベース)
	referencingSet := make(map[string]struct{})

	linkInfoPath := filepath.Join(a.dataDir, ".mdsys", "links.json")
	if linkData, err := os.ReadFile(linkInfoPath); err == nil {
		var edges []GraphEdge
		if err := json.Unmarshal(linkData, &edges); err == nil {
			for _, edge := range edges {
				// このドキュメントをターゲットとして参照しているエッジのみ対象
				if edge.TargetDocID != "" && edge.TargetDocID == docID {
					var refContentPath string
					// SourceDocID から doc_map を引くのが理想
					if edge.SourceDocID != "" {
						if p, ok := docMap[edge.SourceDocID]; ok {
							refContentPath = filepath.ToSlash(p)
						}
					}
					// doc_map に無い場合は Source (doc:/...) からパスを組み立てる
					if refContentPath == "" && strings.HasPrefix(edge.Source, "doc:/") {
						sourcePath := strings.TrimPrefix(edge.Source, "doc:/")
						refContentPath = filepath.ToSlash(filepath.Join("content", sourcePath))
					}

					// 自分自身（リネーム対象ファイル）は除外
					if refContentPath != "" && refContentPath != newContentPath {
						referencingSet[refContentPath] = struct{}{}
					}
				}
			}
			a.logInfo(fmt.Sprintf("RenameFile: doc_id-based references found: %d", len(referencingSet)))
		} else {
			a.logError(fmt.Sprintf("RenameFile: failed to parse links.json: %v", err))
		}
	} else {
		a.logError(fmt.Sprintf("RenameFile: failed to read links.json: %v", err))
	}

	// 既存のパスベース探索で見つかったものもマージするためのスライス
	contentDir := filepath.Join(a.dataDir, "content")
	var referencingFiles []string

	err = filepath.Walk(contentDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		if rel, err := filepath.Rel(a.dataDir, p); err == nil && decisionlog.IsPath(rel) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if info.Mode()&os.ModeSymlink != 0 && a.isDecisionStoragePath(p) {
			return nil
		}
		if info.IsDir() || !strings.HasSuffix(strings.ToLower(info.Name()), ".md") {
			return nil
		}

		// Skip the renamed file itself
		if p == newAbsPath {
			return nil
		}

		content, err := os.ReadFile(p)
		if err != nil {
			return nil // Skip files we can't read
		}

		// Check if content references old path
		contentStr := string(content)
		oldPathBase := strings.TrimSuffix(oldPath, ".md")
		oldPathBaseLower := strings.ToLower(oldPathBase)

		// Check for wiki links and markdown links
		wikiLinkRegex := regexp.MustCompile(`\[\[([^|\]]+)(?:\|([^\]]+))?\]\]`)
		markdownLinkRegex := regexp.MustCompile(`\[([^\]]+)\]\(([^)]+)\)`)

		hasReference := false

		// Check wiki links
		matches := wikiLinkRegex.FindAllStringSubmatch(contentStr, -1)
		for _, match := range matches {
			if len(match) >= 2 {
				title := strings.TrimSuffix(strings.ToLower(match[1]), ".md")
				if title == oldPathBaseLower || title == strings.ToLower(oldPathBase) {
					hasReference = true
					break
				}
			}
		}

		// Check markdown links
		if !hasReference {
			matches = markdownLinkRegex.FindAllStringSubmatch(contentStr, -1)
			for _, match := range matches {
				if len(match) >= 3 {
					url := match[2]
					if strings.HasSuffix(strings.ToLower(url), ".md") {
						urlBase := strings.TrimSuffix(strings.ToLower(url), ".md")
						if urlBase == oldPathBaseLower ||
							strings.HasSuffix(urlBase, "/"+oldPathBaseLower) ||
							url == oldPath || url == oldContentPath {
							hasReference = true
							break
						}
					}
				}
			}
		}

		if hasReference {
			relPath, err := filepath.Rel(a.dataDir, p)
			if err == nil {
				referencingSet[filepath.ToSlash(relPath)] = struct{}{}
			}
		}

		return nil
	})

	if err != nil {
		a.logError(fmt.Sprintf("Error walking content directory: %v", err))
	}

	// マップから最終的なスライスを構築
	for p := range referencingSet {
		referencingFiles = append(referencingFiles, p)
	}

	a.logInfo(fmt.Sprintf("Found %d files referencing %s (doc_id: %s)", len(referencingFiles), oldPath, docID))

	// Update all referencing files
	for _, refPath := range referencingFiles {
		refAbsPath := filepath.Join(a.dataDir, refPath)
		refContent, err := os.ReadFile(refAbsPath)
		if err != nil {
			a.logError(fmt.Sprintf("Failed to read referencing file %s: %v", refPath, err))
			continue
		}

		// Replace links
		updatedContent, err := markdown.ReplaceLinksInContent(string(refContent), oldPath, newPath)
		if err != nil {
			a.logError(fmt.Sprintf("Failed to replace links in %s: %v", refPath, err))
			continue
		}

		// Save updated content
		if err := os.WriteFile(refAbsPath, []byte(updatedContent), 0644); err != nil {
			a.logError(fmt.Sprintf("Failed to save updated file %s: %v", refPath, err))
			continue
		}

		a.logInfo(fmt.Sprintf("Updated references in %s", refPath))
	}

	// Rebuild index
	if err := a.BuildSite(); err != nil {
		a.logError(fmt.Sprintf("Failed to rebuild site: %v", err))
	}

	// Commit to Git if vcs is enabled
	if a.vcs != nil {
		// Use the document paths, not a path relative to dataDir. On macOS the
		// resolved file path may go through /private/var while dataDir stays
		// under /var, so filepath.Rel would not produce content/... .
		commitMessage := fmt.Sprintf("Rename: %s -> %s", oldPath, newPath)
		paths := append([]string{newContentPath}, assets...)
		if hasFigures {
			if _, err := a.vcs.GetFileHash(oldContentPath, ""); err == nil {
				paths = append(paths, oldContentPath)
			}
		}
		if err := a.vcs.CommitFiles(commitMessage, paths...); err != nil {
			a.logError(fmt.Sprintf("Failed to commit renamed file: %v", err))
		}

		// Commit referencing files
		for _, refPath := range referencingFiles {
			relRefPath, err := filepath.Rel(a.dataDir, filepath.Join(a.dataDir, refPath))
			if err == nil {
				commitMessage := fmt.Sprintf("Update references after rename: %s -> %s", oldPath, newPath)
				if err := a.vcs.CommitFile(relRefPath, commitMessage); err != nil {
					a.logError(fmt.Sprintf("Failed to commit updated reference: %v", err))
				}
			}
		}
	}

	// Emit file changed event
	if a.ctx != nil {
		runtime.EventsEmit(a.ctx, "file-renamed", map[string]interface{}{
			"oldPath": oldPath,
			"newPath": newPath,
			"docId":   docID,
		})
	}

	a.logInfo(fmt.Sprintf("Successfully renamed file %s -> %s", oldPath, newPath))
	return nil
}

package files

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"karte/internal/decisionlog"
	fm "karte/internal/frontmatter"
	"karte/internal/inbox"
	"karte/internal/markdown"
)

// LinkEdge contains the fields from links.json used to find references.
type LinkEdge struct {
	Source      string
	SourceDocID string
	TargetDocID string
}

// RenameFile renames a markdown file and updates all references to it
func (s Service) RenameFile(oldPath, newPath string) error {
	// Validate paths
	oldAbsPath, ok := s.ResolveContentPath(oldPath)
	if !ok {
		return fmt.Errorf("invalid old path: %s", oldPath)
	}

	newAbsPath, ok := s.ResolveContentPath(newPath)
	if !ok {
		return fmt.Errorf("invalid new path: %s", newPath)
	}

	for _, name := range []string{oldAbsPath, newAbsPath} {
		relative, err := s.canonicalContentRelative(name)
		if err != nil {
			return err
		}
		if inbox.IsPath(relative) {
			return fmt.Errorf("受信箱の文書は移動できません")
		}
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
	s.logInfo(fmt.Sprintf("Renaming file %s -> %s (doc_id: %s)", oldPath, newPath, docID))

	// Ensure new directory exists
	if err := os.MkdirAll(filepath.Dir(newAbsPath), 0755); err != nil {
		return fmt.Errorf("failed to create directory: %v", err)
	}

	metadata, hasFigures := frontMatter.Raw[s.ExperimentFiguresKey]
	var assets []string
	if hasFigures && filepath.Dir(oldAbsPath) != filepath.Dir(newAbsPath) {
		assets, err = s.MoveExperimentReport(filepath.ToSlash(oldPath), filepath.ToSlash(newPath), oldAbsPath, newAbsPath, oldContent, metadata)
	} else {
		err = os.Rename(oldAbsPath, newAbsPath)
	}
	if err != nil {
		return fmt.Errorf("failed to rename file: %v", err)
	}

	// Update doc_map.json
	docMapPath := filepath.Join(s.DataDir, ".mdsys", "doc_map.json")
	docMap := make(map[string]string)

	// Read existing mapping
	if data, err := os.ReadFile(docMapPath); err == nil {
		if err := json.Unmarshal(data, &docMap); err != nil {
			s.logError(fmt.Sprintf("Failed to parse doc_map.json: %v", err))
			docMap = make(map[string]string)
		}
	}

	// Update mapping (doc_id -> content path)
	oldContentPath := filepath.ToSlash(oldPath)
	newContentPath := filepath.ToSlash(newPath)
	docMap[docID] = newContentPath
	s.logInfo(fmt.Sprintf("Updated doc_map: %s -> %s", docID, newContentPath))

	// Save mapping
	if docMapJSON, err := json.MarshalIndent(docMap, "", "  "); err == nil {
		if err := os.WriteFile(docMapPath, docMapJSON, 0644); err != nil {
			s.logError(fmt.Sprintf("Failed to write doc_map.json: %v", err))
		}
	}

	// Collect files that reference this document based on links.json (doc_id ベース)
	referencingSet := make(map[string]struct{})

	linkInfoPath := filepath.Join(s.DataDir, ".mdsys", "links.json")
	if linkData, err := os.ReadFile(linkInfoPath); err != nil {
		s.logError(fmt.Sprintf("RenameFile: failed to read links.json: %v", err))
	} else if s.DecodeLinks != nil {
		if edges, err := s.DecodeLinks(linkData); err == nil {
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
					if refContentPath != "" && refContentPath != newContentPath && !s.isInboxReference(refContentPath) {
						referencingSet[refContentPath] = struct{}{}
					}
				}
			}
			s.logInfo(fmt.Sprintf("RenameFile: doc_id-based references found: %d", len(referencingSet)))
		} else {
			s.logError(fmt.Sprintf("RenameFile: failed to parse links.json: %v", err))
		}
	}

	// 既存のパスベース探索で見つかったものもマージするためのスライス
	contentDir := filepath.Join(s.DataDir, "content")
	var referencingFiles []string

	err = filepath.Walk(contentDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(s.DataDir, p)
		if err != nil {
			return err
		}
		if decisionlog.IsPath(rel) || inbox.IsPath(rel) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if info.Mode()&os.ModeSymlink != 0 {
			if s.isInboxReference(filepath.ToSlash(rel)) || (s.IsDecisionStoragePath != nil && s.IsDecisionStoragePath(p)) {
				return nil
			}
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
			referencingSet[filepath.ToSlash(rel)] = struct{}{}
		}

		return nil
	})

	if err != nil {
		s.logError(fmt.Sprintf("Error walking content directory: %v", err))
	}

	// マップから最終的なスライスを構築
	for p := range referencingSet {
		if !s.isInboxReference(p) {
			referencingFiles = append(referencingFiles, p)
		}
	}

	s.logInfo(fmt.Sprintf("Found %d files referencing %s (doc_id: %s)", len(referencingFiles), oldPath, docID))

	// Update all referencing files
	for _, refPath := range referencingFiles {
		refAbsPath := filepath.Join(s.DataDir, refPath)
		refContent, err := os.ReadFile(refAbsPath)
		if err != nil {
			s.logError(fmt.Sprintf("Failed to read referencing file %s: %v", refPath, err))
			continue
		}

		// Replace links
		updatedContent, err := markdown.ReplaceLinksInContent(string(refContent), oldPath, newPath)
		if err != nil {
			s.logError(fmt.Sprintf("Failed to replace links in %s: %v", refPath, err))
			continue
		}

		// Save updated content
		if err := os.WriteFile(refAbsPath, []byte(updatedContent), 0644); err != nil {
			s.logError(fmt.Sprintf("Failed to save updated file %s: %v", refPath, err))
			continue
		}

		s.logInfo(fmt.Sprintf("Updated references in %s", refPath))
	}

	// Rebuild index
	if err := s.buildSite(); err != nil {
		s.logError(fmt.Sprintf("Failed to rebuild site: %v", err))
	}

	// Commit to Git if vcs is enabled
	if s.VCS != nil {
		// Use the document paths, not a path relative to dataDir. On macOS the
		// resolved file path may go through /private/var while dataDir stays
		// under /var, so filepath.Rel would not produce content/... .
		commitMessage := fmt.Sprintf("Rename: %s -> %s", oldPath, newPath)
		paths := append([]string{newContentPath}, assets...)
		if hasFigures {
			if _, err := s.VCS.GetFileHash(oldContentPath, ""); err == nil {
				paths = append(paths, oldContentPath)
			}
		}
		if err := s.VCS.CommitFiles(commitMessage, paths...); err != nil {
			s.logError(fmt.Sprintf("Failed to commit renamed file: %v", err))
		}

		// Commit referencing files
		for _, refPath := range referencingFiles {
			relRefPath, err := filepath.Rel(s.DataDir, filepath.Join(s.DataDir, refPath))
			if err == nil {
				commitMessage := fmt.Sprintf("Update references after rename: %s -> %s", oldPath, newPath)
				if err := s.VCS.CommitFile(relRefPath, commitMessage); err != nil {
					s.logError(fmt.Sprintf("Failed to commit updated reference: %v", err))
				}
			}
		}
	}

	// Emit file changed event
	if s.FileRenamed != nil {
		s.FileRenamed(oldPath, newPath, docID)
	}

	s.logInfo(fmt.Sprintf("Successfully renamed file %s -> %s", oldPath, newPath))
	return nil
}

func (s Service) isInboxReference(path string) bool {
	if inbox.IsPath(filepath.Clean(path)) {
		return true
	}
	abs, err := filepath.EvalSymlinks(filepath.Join(s.DataDir, path))
	if err != nil {
		return false
	}
	relative, err := s.canonicalContentRelative(abs)
	return err == nil && inbox.IsPath(relative)
}

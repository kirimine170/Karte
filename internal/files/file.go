package files

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"karte/internal/canonical"
	"karte/internal/docid"
	"karte/internal/ephyrecordsv2"
	fm "karte/internal/frontmatter"
	gitvcs "karte/internal/git"
	"karte/internal/inbox"
)

// CreateNewFile creates a new markdown file in the content directory
func (s Service) CreateNewFile(filename string) (bool, error) {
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

	filePath := filepath.Join(s.DataDir, "content", filename)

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

	s.logInfo(fmt.Sprintf("Created new file: %s", filePath))
	return true, nil
}

// LoadFile loads the content of a markdown file
// For PDF files, returns an empty string since PDFs are not editable
func (s Service) LoadFile(path string) (string, error) {
	s.logPrivate(fmt.Sprintf("LoadFile called with path: %s", path))

	absPath, ok := s.ResolveContentPath(path)
	if !ok {
		s.logError("file path is invalid")
		return "", fmt.Errorf("invalid path: %s", path)
	}

	s.logPrivate(fmt.Sprintf("Resolved path: %s", absPath))

	// Check if this is a PDF file
	if strings.HasSuffix(strings.ToLower(path), ".pdf") {
		s.logInfo("PDF file detected，returning empty content")
		return "", nil
	}

	var contentStr string
	err := canonical.WithWriter(s.DataDir, func(w *canonical.Writer) error {
		relative, err := s.canonicalContentRelative(absPath)
		if err != nil {
			return err
		}
		if inbox.IsMessagePath(relative) {
			data, err := w.Read(relative)
			contentStr = string(data)
			return err
		}
		service, err := ephyrecordsv2.New(s.DataDir, s.EphyConfigRoot)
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
		if IsSharedMirror(relative) {
			// Opening a shared file must not rewrite it, or the next sync would upload that edit to Drive.
			return nil
		}
		normalized, _, err := s.EnsureDocID(contentStr)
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

	s.logInfo(fmt.Sprintf("Successfully loaded file (content length: %d)", len(contentStr)))
	return contentStr, nil
}

// SaveFile saves content to a Markdown file and commits any accompanying assets.
func (s Service) SaveFile(path, content string, assets []string, beforeReplace func(string) error) error {
	absPath, ok := s.ResolveContentPath(path)
	if !ok {
		return fmt.Errorf("invalid path: %s", path)
	}
	relative, err := s.canonicalContentRelative(absPath)
	if err != nil {
		return err
	}
	if inbox.IsPath(path) || inbox.IsPath(relative) {
		if !inbox.IsMessagePath(path) || filepath.ToSlash(relative) != path {
			return fmt.Errorf("受信箱の文書は編集できません")
		}
		err := canonical.WithWriter(s.DataDir, func(w *canonical.Writer) error {
			w.BeforeReplace = beforeReplace
			return inbox.SaveMessage(w, relative, content)
		})
		if err == nil && s.FileChanged != nil {
			s.FileChanged(path)
		}
		return err
	}
	var oldHash, newHash string
	managed := false
	err = canonical.WithWriter(s.DataDir, func(w *canonical.Writer) error {
		w.BeforeReplace = beforeReplace
		service, err := ephyrecordsv2.New(s.DataDir, s.EphyConfigRoot)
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
		normalized, _, err := s.EnsureDocID(content)
		if err != nil {
			return err
		}
		frontMatter, body := fm.ParseFrontMatter(normalized)
		if frontMatter != nil {
			content = fm.FormatFrontMatter(frontMatter) + body
		} else {
			content = normalized
		}
		if s.VCS != nil {
			conflict, err := gitvcs.DetectConflictWithContent(s.VCS, s.DataDir, filepath.ToSlash(relative), content)
			if err != nil {
				return err
			}
			if conflict != nil {
				if conflict.Severity == gitvcs.ConflictCritical {
					if s.ConflictDetected != nil {
						s.ConflictDetected(conflict)
					}
					return fmt.Errorf("conflict detected: existing content preserved")
				}
				merged, severity, err := gitvcs.AutoMergeMarkdown(conflict.BaseContent, content, conflict.RemoteContent)
				if err != nil || severity == gitvcs.ConflictCritical {
					if s.ConflictDetected != nil {
						s.ConflictDetected(conflict)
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
		if s.VCS != nil && oldHash != newHash {
			paths := append([]string{filepath.ToSlash(relative)}, assets...)
			if err := s.VCS.CommitFiles(fmt.Sprintf("Update: %s", path), paths...); err != nil {
				s.logError(fmt.Sprintf("Failed to commit file to git: %v", err))
			}
		}
		if err := s.buildSite(); err != nil {
			s.logError(fmt.Sprintf("Failed to build site after save: %v", err))
		}
	}
	if s.FileChanged != nil {
		s.FileChanged(path)
	}
	return nil
}

// createBackup creates a backup of the file before conflict resolution
func (s Service) createBackup(path, content string) error {
	backupDir := filepath.Join(s.DataDir, ".backups")
	if err := os.MkdirAll(backupDir, 0755); err != nil {
		return fmt.Errorf("failed to create backup directory: %v", err)
	}

	timestamp := time.Now().Format("20060102_150405")
	safePath := strings.ReplaceAll(path, "/", "_")
	backupPath := filepath.Join(backupDir, fmt.Sprintf("%s_%s.md", safePath, timestamp))

	if err := os.WriteFile(backupPath, []byte(content), 0644); err != nil {
		return fmt.Errorf("failed to write backup: %v", err)
	}

	s.logInfo(fmt.Sprintf("Created backup: %s", backupPath))
	return nil
}

// EnsureDocID ensures that the content has a doc_id in frontmatter, generating one if needed
// Returns the content with doc_id and the doc_id value
func (s Service) EnsureDocID(content string) (string, string, error) {
	frontMatter, body := fm.ParseFrontMatter(content)

	var docID string
	if frontMatter != nil {
		docID = frontMatter.DocID
	}

	// If doc_id doesn't exist, generate one
	if docID == "" {
		// Ensure .mdsys directory exists
		mdsysDir := filepath.Join(s.DataDir, ".mdsys")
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
func (s Service) ResolveConflict(path, strategy string) error {
	absPath, ok := s.ResolveContentPath(path)
	if !ok {
		return fmt.Errorf("invalid path: %s", path)
	}

	if s.VCS == nil {
		return fmt.Errorf("git repository not initialized")
	}

	relPath, err := filepath.Rel(s.DataDir, absPath)
	if err != nil {
		return fmt.Errorf("failed to get relative path: %v", err)
	}

	// Get conflict info
	conflict, err := gitvcs.DetectConflict(s.VCS, s.DataDir, relPath)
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
	if err := s.VCS.CommitFile(relPath, commitMessage); err != nil {
		s.logError(fmt.Sprintf("Failed to commit conflict resolution: %v", err))
	}

	s.logInfo(fmt.Sprintf("Resolved conflict for %s using strategy: %s", path, strategy))
	return nil
}

// IsSharedMirror reports whether a data-dir relative path is inside a synced Google Drive mirror.
func IsSharedMirror(relative string) bool {
	return strings.HasPrefix(filepath.ToSlash(relative), "content/shared/")
}

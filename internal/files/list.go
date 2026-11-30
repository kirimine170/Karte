package files

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
	"karte/internal/ephyrecordsv2"
	fm "karte/internal/frontmatter"
)

// GetFileList returns Markdown and PDF files in the content directory
func (s Service) GetFileList() []FileItem {
	var files []FileItem
	contentDir := filepath.Join(s.DataDir, "content")

	s.logInfo(fmt.Sprintf("GetFileList: contentDir=%s", contentDir))

	// Check if content directory exists
	if _, err := os.Stat(contentDir); os.IsNotExist(err) {
		s.logError(fmt.Sprintf("Content directory does not exist: %s", contentDir))
		return []FileItem{}
	}

	service, serviceErr := ephyrecordsv2.New(s.DataDir, s.EphyConfigRoot)
	if serviceErr != nil {
		return []FileItem{}
	}
	var managed map[string]bool
	if err := canonical.WithWriter(s.DataDir, func(w *canonical.Writer) error { var err error; managed, err = canonical.ManagedPaths(w); return err }); err != nil {
		return []FileItem{}
	}
	err := filepath.Walk(contentDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			s.logError(fmt.Sprintf("Error walking path %s: %v", p, err))
			return nil
		}
		if rel, err := filepath.Rel(s.DataDir, p); err == nil && decisionlog.IsPath(rel) {
			if info.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		if info.IsDir() || (info.Mode()&os.ModeSymlink != 0 && s.IsDecisionStoragePath != nil && s.IsDecisionStoragePath(p)) {
			return nil
		}
		lowerName := strings.ToLower(info.Name())
		isMarkdown := strings.HasSuffix(lowerName, ".md")
		isPdf := strings.HasSuffix(lowerName, ".pdf")
		if isMarkdown || isPdf {
			// Generate path relative to dataDir so that it starts with "content/..."
			rel, err := filepath.Rel(s.DataDir, p)
			if err != nil {
				s.logError(fmt.Sprintf("Failed to get relative path for %s: %v", p, err))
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
						err := canonical.WithWriter(s.DataDir, func(w *canonical.Writer) error {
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
					s.logError(fmt.Sprintf("Failed to read file %s: %v", p, err))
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
			s.logInfo(fmt.Sprintf("Found file: %s -> %s", fileItem.Path, fileItem.Title))
		}
		return nil
	})

	if err != nil {
		s.logError(fmt.Sprintf("Error walking content directory: %v", err))
		return []FileItem{}
	}

	s.logInfo(fmt.Sprintf("GetFileList completed: Found %d files (markdown and PDF)", len(files)))
	if len(files) > 0 {
		s.logInfo(fmt.Sprintf("First file: %s", files[0].Path))
	}
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })
	return files
}

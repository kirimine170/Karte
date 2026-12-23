package media

import (
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// ImageItem represents an image file in the gallery
type ImageItem struct {
	Path         string    `json:"path"`
	Name         string    `json:"name"`
	Size         int64     `json:"size"`
	ModTime      time.Time `json:"modTime"`
	MetadataPath string    `json:"metadataPath,omitempty"`
	OriginalPath string    `json:"originalPath,omitempty"`
}

// CSVItem represents a CSV file in the gallery
type CSVItem struct {
	Path    string    `json:"path"`
	Name    string    `json:"name"`
	Size    int64     `json:"size"`
	ModTime time.Time `json:"modTime"`
}

// GetImageList returns image files from the shared image directory and Web Clip assets.
func (s Service) GetImageList() []ImageItem {
	var images []ImageItem
	imageDir := filepath.Join(s.DataDir, "data", "image")
	root, rootErr := os.OpenRoot(s.DataDir)
	if rootErr == nil {
		defer root.Close()
	}
	originals := make(map[string]bool)

	s.logInfo(fmt.Sprintf("GetImageList: imageDir=%s", imageDir))

	// Check if image directory exists
	if rootErr != nil {
		s.logInfo(fmt.Sprintf("Image directory does not exist: %s", imageDir))
	} else {
		err := filepath.Walk(imageDir, func(p string, info os.FileInfo, err error) error {
			if err != nil {
				s.logError(fmt.Sprintf("Error walking path %s: %v", p, err))
				return nil
			}
			if !info.Mode().IsRegular() {
				return nil
			}
			if strings.ToLower(filepath.Ext(info.Name())) != ".webp" || s.isDecisionPath(p) {
				return nil
			}

			rel, _ := filepath.Rel(s.DataDir, p)
			rel = filepath.ToSlash(rel)
			if _, err := fileInfo(root, rel); err != nil {
				return nil
			}
			source, _ := webpSource(root, rel)
			original := s.findOriginalImagePath(rel)
			if source != "" {
				originals[source] = true
				if original == "" {
					original = source
				}
			}
			imageItem := ImageItem{
				Path:         rel,
				Name:         info.Name(),
				Size:         info.Size(),
				ModTime:      info.ModTime(),
				MetadataPath: metadataPathFromImage(rel),
				OriginalPath: original,
			}
			images = append(images, imageItem)
			s.logInfo(fmt.Sprintf("Found image: %s", imageItem.Path))
			return nil
		})

		if err != nil {
			s.logError(fmt.Sprintf("Error walking image directory: %v", err))
		}
	}

	visible := images[:0]
	for _, item := range images {
		if !originals[item.Path] {
			visible = append(visible, item)
		}
	}
	images = visible
	clipImages := s.getWebClipAssetImageList()
	images = append(images, clipImages...)

	// Sort by modification time (newest first)
	sort.Slice(images, func(i, j int) bool {
		return images[i].ModTime.After(images[j].ModTime)
	})

	s.logInfo(fmt.Sprintf("Found %d image files", len(images)))
	return images
}

func (s Service) getWebClipAssetImageList() []ImageItem {
	assetRoot := filepath.Join(s.DataDir, "content", "clips", "assets")
	if _, err := os.Stat(assetRoot); os.IsNotExist(err) {
		return nil
	}

	type candidate struct {
		path string
		info os.FileInfo
	}
	candidates := map[string]candidate{}
	err := filepath.Walk(assetRoot, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			s.logError(fmt.Sprintf("Error walking web clip asset path %s: %v", p, err))
			return nil
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(info.Name()))
		if !isGalleryImageExt(ext) || s.isDecisionPath(p) {
			return nil
		}
		baseKey := strings.TrimSuffix(filepath.ToSlash(p), ext)
		existing, exists := candidates[baseKey]
		if !exists || ext == ".webp" || strings.ToLower(filepath.Ext(existing.path)) != ".webp" {
			candidates[baseKey] = candidate{path: p, info: info}
		}
		return nil
	})
	if err != nil {
		s.logError(fmt.Sprintf("Error walking web clip asset directory: %v", err))
		return nil
	}

	images := make([]ImageItem, 0, len(candidates))
	for _, candidate := range candidates {
		rel, err := filepath.Rel(s.DataDir, candidate.path)
		if err != nil {
			continue
		}
		rel = filepath.ToSlash(rel)
		images = append(images, ImageItem{
			Path:         rel,
			Name:         candidate.info.Name(),
			Size:         candidate.info.Size(),
			ModTime:      candidate.info.ModTime(),
			MetadataPath: metadataPathFromImage(rel),
			OriginalPath: s.findOriginalImagePath(rel),
		})
	}
	return images
}

func isGalleryImageExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp":
		return true
	default:
		return false
	}
}

// GetCsvList returns a list of CSV files in the data/csv directory
func (s Service) GetCsvList() []CSVItem {
	csvs := []CSVItem{}
	csvDir := filepath.Join(s.DataDir, "data", "csv")

	s.logInfo(fmt.Sprintf("GetCsvList: csvDir=%s", csvDir))

	// Check if csv directory exists
	if _, err := os.Stat(csvDir); os.IsNotExist(err) {
		s.logInfo(fmt.Sprintf("CSV directory does not exist: %s", csvDir))
		return []CSVItem{}
	}

	err := filepath.Walk(csvDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			s.logError(fmt.Sprintf("Error walking path %s: %v", p, err))
			return nil
		}
		if !info.Mode().IsRegular() {
			return nil
		}
		if strings.ToLower(filepath.Ext(info.Name())) != ".csv" || s.isDecisionPath(p) {
			return nil
		}

		rel, _ := filepath.Rel(s.DataDir, p)
		rel = filepath.ToSlash(rel)
		if _, err := csvName(rel); err != nil {
			return nil
		}
		csvItem := CSVItem{
			Path:    rel,
			Name:    info.Name(),
			Size:    info.Size(),
			ModTime: info.ModTime(),
		}
		csvs = append(csvs, csvItem)
		s.logInfo(fmt.Sprintf("Found CSV: %s", csvItem.Path))
		return nil
	})

	if err != nil {
		s.logError(fmt.Sprintf("Error walking CSV directory: %v", err))
		return []CSVItem{}
	}

	// Sort by modification time (newest first)
	sort.Slice(csvs, func(i, j int) bool {
		return csvs[i].ModTime.After(csvs[j].ModTime)
	})

	return csvs
}

func (s Service) findOriginalImagePath(webpRelPath string) string {
	if webpRelPath == "" {
		return ""
	}
	base := strings.TrimSuffix(webpRelPath, filepath.Ext(webpRelPath))
	for _, ext := range backupImageExtCandidates {
		candidate := base + ext
		abs := filepath.Join(s.DataDir, filepath.FromSlash(candidate))
		if fileExists(abs) && !s.isDecisionPath(abs) {
			return filepath.ToSlash(candidate)
		}
	}
	return ""
}

func metadataPathFromImage(imageRelPath string) string {
	ext := filepath.Ext(imageRelPath)
	return strings.TrimSuffix(imageRelPath, ext) + ".yaml"
}

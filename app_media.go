package main

import (
	"bytes"
	"encoding/base64"
	"encoding/csv"
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"karte/internal/audio"
	fm "karte/internal/frontmatter"
	"karte/internal/screenshot"
	"karte/internal/webpchunk"
	"karte/internal/webputil"

	"github.com/wailsapp/wails/v2/pkg/runtime"
	"gopkg.in/yaml.v3"
)

var (
	supportedImageExt = map[string]struct{}{
		".jpg":  {},
		".jpeg": {},
		".png":  {},
		".gif":  {},
		".webp": {},
	}
	backupImageExtCandidates = []string{".jpg", ".jpeg", ".png", ".gif"}
)

// CaptureScreenInteractive captures a screenshot using the platform-specific
// implementation and stores it under karte_data/data/image as a WebP file.
// It returns the image path relative to dataDir (e.g. "data/image/xxx.webp").
func (a *App) CaptureScreenInteractive() (string, error) {
	if a == nil {
		return "", fmt.Errorf("app is not initialized")
	}
	if a.dataDir == "" {
		return "", fmt.Errorf("dataDir is not initialized")
	}

	a.logInfo("CaptureScreenInteractive: start")
	path, err := screenshot.CaptureScreenInteractive(a.dataDir)
	if err != nil {
		a.logError(fmt.Sprintf("CaptureScreenInteractive failed: %v", err))
		return "", err
	}

	a.logInfo(fmt.Sprintf("CaptureScreenInteractive: saved screenshot to %s", path))
	return path, nil
}

// GetImageList returns image files from the shared image directory and Web Clip assets.
func (a *App) GetImageList() []ImageItem {
	var images []ImageItem
	imageDir := filepath.Join(a.dataDir, "data", "image")

	a.logInfo(fmt.Sprintf("GetImageList: imageDir=%s", imageDir))

	// Check if image directory exists
	if _, err := os.Stat(imageDir); os.IsNotExist(err) {
		a.logInfo(fmt.Sprintf("Image directory does not exist: %s", imageDir))
	} else {
		err := filepath.Walk(imageDir, func(p string, info os.FileInfo, err error) error {
			if err != nil {
				a.logError(fmt.Sprintf("Error walking path %s: %v", p, err))
				return nil
			}
			if info.IsDir() {
				return nil
			}
			if strings.ToLower(filepath.Ext(info.Name())) != ".webp" {
				return nil
			}

			rel, _ := filepath.Rel(a.dataDir, p)
			rel = filepath.ToSlash(rel)
			metadataPath := strings.TrimSuffix(rel, ".webp") + ".yaml"
			imageItem := ImageItem{
				Path:         rel,
				Name:         info.Name(),
				Size:         info.Size(),
				ModTime:      info.ModTime(),
				MetadataPath: metadataPath,
				OriginalPath: a.findOriginalImagePath(rel),
			}
			images = append(images, imageItem)
			a.logInfo(fmt.Sprintf("Found image: %s", imageItem.Path))
			return nil
		})

		if err != nil {
			a.logError(fmt.Sprintf("Error walking image directory: %v", err))
		}
	}

	clipImages := a.getWebClipAssetImageList()
	images = append(images, clipImages...)

	// Sort by modification time (newest first)
	sort.Slice(images, func(i, j int) bool {
		return images[i].ModTime.After(images[j].ModTime)
	})

	a.logInfo(fmt.Sprintf("Found %d image files", len(images)))
	return images
}

func (a *App) getWebClipAssetImageList() []ImageItem {
	assetRoot := filepath.Join(a.dataDir, "content", "clips", "assets")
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
			a.logError(fmt.Sprintf("Error walking web clip asset path %s: %v", p, err))
			return nil
		}
		if info.IsDir() {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(info.Name()))
		if !isGalleryImageExt(ext) {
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
		a.logError(fmt.Sprintf("Error walking web clip asset directory: %v", err))
		return nil
	}

	images := make([]ImageItem, 0, len(candidates))
	for _, candidate := range candidates {
		rel, err := filepath.Rel(a.dataDir, candidate.path)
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
			OriginalPath: a.findOriginalImagePath(rel),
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
func (a *App) GetCsvList() []CSVItem {
	var csvs []CSVItem
	csvDir := filepath.Join(a.dataDir, "data", "csv")

	a.logInfo(fmt.Sprintf("GetCsvList: csvDir=%s", csvDir))

	// Check if csv directory exists
	if _, err := os.Stat(csvDir); os.IsNotExist(err) {
		a.logInfo(fmt.Sprintf("CSV directory does not exist: %s", csvDir))
		return []CSVItem{}
	}

	err := filepath.Walk(csvDir, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			a.logError(fmt.Sprintf("Error walking path %s: %v", p, err))
			return nil
		}
		if info.IsDir() {
			return nil
		}
		if strings.ToLower(filepath.Ext(info.Name())) != ".csv" {
			return nil
		}

		rel, _ := filepath.Rel(a.dataDir, p)
		rel = filepath.ToSlash(rel)
		csvItem := CSVItem{
			Path:    rel,
			Name:    info.Name(),
			Size:    info.Size(),
			ModTime: info.ModTime(),
		}
		csvs = append(csvs, csvItem)
		a.logInfo(fmt.Sprintf("Found CSV: %s", csvItem.Path))
		return nil
	})

	if err != nil {
		a.logError(fmt.Sprintf("Error walking CSV directory: %v", err))
		return []CSVItem{}
	}

	// Sort by modification time (newest first)
	sort.Slice(csvs, func(i, j int) bool {
		return csvs[i].ModTime.After(csvs[j].ModTime)
	})

	return csvs
}

// GetImageMetadata returns the YAML metadata associated with the provided image.
// If metadata file doesn't exist, it reads tags from WebP chunk and generates metadata.
func (a *App) GetImageMetadata(imagePath string) (string, error) {
	relImagePath, _, err := a.resolveImagePath(imagePath)
	if err != nil {
		return "", err
	}
	metaRelPath := metadataPathFromImage(relImagePath)
	metaAbsPath := filepath.Join(a.dataDir, filepath.FromSlash(metaRelPath))

	var metadataContent string
	var metadataMap map[string]interface{}

	// Try to read metadata file
	if _, err := os.Stat(metaAbsPath); err == nil {
		data, err := os.ReadFile(metaAbsPath)
		if err != nil {
			return "", fmt.Errorf("read metadata: %w", err)
		}
		metadataContent = string(data)

		// Parse metadata to map
		var validation interface{}
		if yamlErr := yaml.Unmarshal(data, &validation); yamlErr == nil {
			if mapVal, ok := validation.(map[string]interface{}); ok {
				metadataMap = mapVal
			} else {
				metadataMap = make(map[string]interface{})
			}
		} else if jsonErr := json.Unmarshal(data, &validation); jsonErr == nil {
			if mapVal, ok := validation.(map[string]interface{}); ok {
				metadataMap = mapVal
			} else {
				metadataMap = make(map[string]interface{})
			}
		} else {
			metadataMap = make(map[string]interface{})
		}
	} else {
		// Metadata file doesn't exist, create empty map
		metadataMap = make(map[string]interface{})
		metadataContent = "{}\n"
	}

	// Read tags from WebP chunk if it's a WebP file
	imageAbsPath := filepath.Join(a.dataDir, filepath.FromSlash(relImagePath))
	if strings.ToLower(filepath.Ext(relImagePath)) == ".webp" {
		webpTags, err := webpchunk.ReadTagsFromWebP(imageAbsPath)
		if err != nil {
			// Log error but continue (metadata file may still have tags)
			a.logError(fmt.Sprintf("Failed to read tags from WebP chunk: %v", err))
		} else if len(webpTags) > 0 {
			// Merge WebP tags with existing metadata tags
			existingTags := a.extractTagsFromMetadata(metadataMap)
			// Combine and deduplicate
			tagMap := make(map[string]bool)
			for _, tag := range existingTags {
				tagMap[tag] = true
			}
			for _, tag := range webpTags {
				tagMap[tag] = true
			}
			combinedTags := make([]string, 0, len(tagMap))
			for tag := range tagMap {
				combinedTags = append(combinedTags, tag)
			}
			// Update metadata map with combined tags
			if len(combinedTags) > 0 {
				metadataMap["tags"] = strings.Join(combinedTags, ", ")
			}

			// If metadata file didn't exist, generate new metadata with tags
			if _, err := os.Stat(metaAbsPath); os.IsNotExist(err) {
				// Generate YAML from map
				yamlBytes, err := yaml.Marshal(metadataMap)
				if err == nil {
					metadataContent = string(yamlBytes)
				}
			} else {
				// Update existing metadata content with tags
				// Try to preserve original format (YAML or JSON)
				if strings.TrimSpace(metadataContent) == "{}" || strings.TrimSpace(metadataContent) == "" {
					// Empty metadata, generate YAML
					yamlBytes, err := yaml.Marshal(metadataMap)
					if err == nil {
						metadataContent = string(yamlBytes)
					}
				} else {
					// Try to update tags in existing content
					// For simplicity, regenerate from map
					yamlBytes, err := yaml.Marshal(metadataMap)
					if err == nil {
						metadataContent = string(yamlBytes)
					}
				}
			}
		}

	}

	return metadataContent, nil
}

// GetImageSystemMetadata returns privileged image metadata stored in the KMTD WebP chunk.
func (a *App) GetImageSystemMetadata(imagePath string) (string, error) {
	relImagePath, _, err := a.resolveImagePath(imagePath)
	if err != nil {
		return "", err
	}
	imageAbsPath := filepath.Join(a.dataDir, filepath.FromSlash(relImagePath))

	var metadata map[string]interface{}
	if strings.ToLower(filepath.Ext(relImagePath)) == ".webp" {
		if webClipMetadata, err := readWebClipMetadataChunk(imageAbsPath); err != nil {
			a.logError(fmt.Sprintf("Failed to read Web Clip metadata from WebP chunk: %v", err))
		} else if webClipMetadata != nil {
			metadata = webClipMetadata
		}
	}
	if metadata == nil {
		metadata = a.webClipMetadataFromManifest(relImagePath)
	}
	if metadata == nil {
		return "{}\n", nil
	}
	yamlBytes, err := yaml.Marshal(metadata)
	if err != nil {
		return "", fmt.Errorf("marshal system metadata: %w", err)
	}
	return string(yamlBytes), nil
}

// SaveImageMetadata writes YAML metadata for the image, validating the format beforehand.
func (a *App) SaveImageMetadata(imagePath, yamlContent string) (bool, error) {
	if imagePath == "" {
		return false, fmt.Errorf("image path is required")
	}

	relImagePath, _, err := a.resolveImagePath(imagePath)
	if err != nil {
		return false, err
	}

	if strings.TrimSpace(yamlContent) == "" {
		yamlContent = "{}\n"
	}

	// Try to parse as YAML first, then JSON
	var validation interface{}
	var metadataMap map[string]interface{}
	yamlErr := yaml.Unmarshal([]byte(yamlContent), &validation)
	if yamlErr != nil {
		// Try JSON format
		jsonErr := json.Unmarshal([]byte(yamlContent), &validation)
		if jsonErr != nil {
			return false, fmt.Errorf("invalid YAML/JSON: YAML error: %v, JSON error: %v", yamlErr, jsonErr)
		}
		// JSON parsed successfully, convert to map
		if mapVal, ok := validation.(map[string]interface{}); ok {
			metadataMap = mapVal
		} else {
			metadataMap = make(map[string]interface{})
		}
	} else {
		// YAML parsed successfully
		if mapVal, ok := validation.(map[string]interface{}); ok {
			metadataMap = mapVal
		} else {
			metadataMap = make(map[string]interface{})
		}
	}

	metaRelPath := metadataPathFromImage(relImagePath)
	metaAbsPath := filepath.Join(a.dataDir, filepath.FromSlash(metaRelPath))

	if err := os.MkdirAll(filepath.Dir(metaAbsPath), 0o755); err != nil {
		return false, fmt.Errorf("prepare metadata directory: %w", err)
	}

	if err := os.WriteFile(metaAbsPath, []byte(yamlContent), 0o644); err != nil {
		return false, fmt.Errorf("write metadata file: %w", err)
	}

	// Extract tags from metadata and save to WebP chunk
	tags := a.extractTagsFromMetadata(metadataMap)
	// Check if the image is a WebP file
	imageAbsPath := filepath.Join(a.dataDir, filepath.FromSlash(relImagePath))
	if strings.ToLower(filepath.Ext(relImagePath)) == ".webp" {
		if err := webpchunk.WriteTagsToWebP(imageAbsPath, tags); err != nil {
			// Log error but don't fail the operation (metadata file is already saved)
			a.logError(fmt.Sprintf("Failed to write tags to WebP chunk: %v", err))
		} else {
			a.logInfo(fmt.Sprintf("Saved tags to WebP chunk: %v", tags))
		}
	}

	a.logInfo(fmt.Sprintf("Saved image metadata: %s", metaRelPath))
	return true, nil
}

// SaveImageSystemMetadata writes privileged metadata to the KMTD WebP chunk.
// Permission checks will be added here when the authorization model exists.
func (a *App) SaveImageSystemMetadata(imagePath, metadataContent string) (bool, error) {
	if imagePath == "" {
		return false, fmt.Errorf("image path is required")
	}

	relImagePath, _, err := a.resolveImagePath(imagePath)
	if err != nil {
		return false, err
	}
	if strings.ToLower(filepath.Ext(relImagePath)) != ".webp" {
		return false, fmt.Errorf("system metadata can only be saved to WebP images")
	}
	if strings.TrimSpace(metadataContent) == "" {
		metadataContent = "{}\n"
	}

	metadataMap, err := parseImageMetadataMap([]byte(metadataContent))
	if err != nil {
		return false, err
	}
	if _, ok := metadataMap["schema"]; !ok && len(metadataMap) > 0 {
		metadataMap["schema"] = "karte.image.metadata.v1"
	}
	jsonBytes, err := json.MarshalIndent(metadataMap, "", "  ")
	if err != nil {
		return false, fmt.Errorf("marshal system metadata: %w", err)
	}

	imageAbsPath := filepath.Join(a.dataDir, filepath.FromSlash(relImagePath))
	if err := webpchunk.WriteMetadataToWebP(imageAbsPath, jsonBytes); err != nil {
		return false, fmt.Errorf("write system metadata chunk: %w", err)
	}
	a.logInfo(fmt.Sprintf("Saved image system metadata to KMTD chunk: %s", relImagePath))
	return true, nil
}

func parseImageMetadataMap(data []byte) (map[string]interface{}, error) {
	var validation interface{}
	if yamlErr := yaml.Unmarshal(data, &validation); yamlErr == nil {
		if mapVal, ok := normalizeMetadataMap(validation); ok {
			return mapVal, nil
		}
		return map[string]interface{}{}, nil
	}
	if jsonErr := json.Unmarshal(data, &validation); jsonErr == nil {
		if mapVal, ok := normalizeMetadataMap(validation); ok {
			return mapVal, nil
		}
		return map[string]interface{}{}, nil
	}
	return nil, fmt.Errorf("invalid YAML/JSON")
}

func normalizeMetadataMap(value interface{}) (map[string]interface{}, bool) {
	switch typed := value.(type) {
	case map[string]interface{}:
		return typed, true
	case map[interface{}]interface{}:
		result := make(map[string]interface{}, len(typed))
		for key, val := range typed {
			keyStr, ok := key.(string)
			if !ok {
				continue
			}
			result[keyStr] = val
		}
		return result, true
	default:
		return nil, false
	}
}

func isSupportedImageExt(name string) bool {
	ext := strings.ToLower(filepath.Ext(name))
	_, ok := supportedImageExt[ext]
	return ok
}

func sanitizeImageBaseName(name string) string {
	base := audio.SanitizeFileName(name)
	if base == "" || base == "audio" {
		return "image"
	}
	return base
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

func (a *App) findOriginalImagePath(webpRelPath string) string {
	if webpRelPath == "" {
		return ""
	}
	base := strings.TrimSuffix(webpRelPath, ".webp")
	for _, ext := range backupImageExtCandidates {
		candidate := base + ext
		abs := filepath.Join(a.dataDir, filepath.FromSlash(candidate))
		if fileExists(abs) {
			return filepath.ToSlash(candidate)
		}
	}
	sourceCandidate := base + "_source.webp"
	abs := filepath.Join(a.dataDir, filepath.FromSlash(sourceCandidate))
	if fileExists(abs) {
		return filepath.ToSlash(sourceCandidate)
	}
	return ""
}

func (a *App) resolveImagePath(imagePath string) (string, string, error) {
	if imagePath == "" {
		return "", "", fmt.Errorf("image path is empty")
	}

	if filepath.IsAbs(imagePath) {
		rel, err := filepath.Rel(a.dataDir, imagePath)
		if err != nil {
			return "", "", fmt.Errorf("resolve image path: %w", err)
		}
		if strings.HasPrefix(rel, "..") {
			return "", "", fmt.Errorf("image path resolves outside data directory")
		}
		return filepath.ToSlash(rel), imagePath, nil
	}

	cleanRel := filepath.ToSlash(filepath.Clean(imagePath))
	if strings.HasPrefix(cleanRel, "..") {
		return "", "", fmt.Errorf("image path resolves outside data directory")
	}
	abs := filepath.Join(a.dataDir, filepath.FromSlash(cleanRel))
	return cleanRel, abs, nil
}

func metadataPathFromImage(imageRelPath string) string {
	ext := filepath.Ext(imageRelPath)
	return strings.TrimSuffix(imageRelPath, ext) + ".yaml"
}

// extractTagsFromMetadata extracts tags from metadata map
// Supports both string (comma-separated) and array formats
func (a *App) extractTagsFromMetadata(metadataMap map[string]interface{}) []string {
	if metadataMap == nil {
		return []string{}
	}

	tagsValue, exists := metadataMap["tags"]
	if !exists {
		return []string{}
	}

	var tagsStr string
	switch v := tagsValue.(type) {
	case string:
		tagsStr = v
	case []interface{}:
		// Convert array to comma-separated string
		var tagStrs []string
		for _, item := range v {
			if str, ok := item.(string); ok {
				tagStrs = append(tagStrs, str)
			}
		}
		tagsStr = strings.Join(tagStrs, ",")
	default:
		return []string{}
	}

	// Normalize tags using frontmatter package
	return fm.NormalizeTags(tagsStr)
}

// ImportImageFile copies an image file into karte_data/data/image.
func (a *App) ImportImageFile(src string) (string, error) {
	if src == "" {
		return "", fmt.Errorf("source path is required")
	}
	info, err := os.Stat(src)
	if err != nil {
		return "", fmt.Errorf("stat image: %w", err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("image path must be a file")
	}
	f, err := os.Open(src)
	if err != nil {
		return "", fmt.Errorf("open image: %w", err)
	}
	defer f.Close()
	return a.importImageFromReader(info.Name(), f)
}

// ImportImageBase64 saves image content provided as base64 (used when native paths are not available).
func (a *App) ImportImageBase64(filename, base64Data string) (string, error) {
	if filename == "" {
		return "", fmt.Errorf("filename is required")
	}
	if base64Data == "" {
		return "", fmt.Errorf("image data is empty")
	}
	data, err := base64.StdEncoding.DecodeString(base64Data)
	if err != nil {
		return "", fmt.Errorf("decode image data: %w", err)
	}
	return a.importImageFromReader(filename, bytes.NewReader(data))
}

func (a *App) importImageFromReader(originalName string, src io.Reader) (string, error) {
	if originalName == "" {
		return "", fmt.Errorf("original name is required")
	}
	if !isSupportedImageExt(originalName) {
		return "", fmt.Errorf("unsupported image format: %s", filepath.Ext(originalName))
	}

	destDir := filepath.Join(a.dataDir, "data", "image")
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return "", fmt.Errorf("prepare image dir: %w", err)
	}

	ext := strings.ToLower(filepath.Ext(originalName))
	base := sanitizeImageBaseName(strings.TrimSuffix(originalName, ext))
	timestamp := time.Now().Format("20060102-150405")
	prefix := fmt.Sprintf("%s_%s", timestamp, base)

	data, err := io.ReadAll(src)
	if err != nil {
		return "", fmt.Errorf("read image data: %w", err)
	}

	baseIndex := 1
	originalSuffix := ""
	if ext == ".webp" {
		originalSuffix = "_source"
	}

	var originalFilename, webpFilename string
	for {
		baseName := prefix
		if baseIndex > 1 {
			baseName = fmt.Sprintf("%s_%02d", prefix, baseIndex)
		}
		originalFilename = baseName + originalSuffix + ext
		webpFilename = baseName + ".webp"
		if !fileExists(filepath.Join(destDir, originalFilename)) && !fileExists(filepath.Join(destDir, webpFilename)) {
			break
		}
		baseIndex++
	}

	originalDestPath := filepath.Join(destDir, originalFilename)
	if err := os.WriteFile(originalDestPath, data, 0o644); err != nil {
		return "", fmt.Errorf("write original image file: %w", err)
	}

	img, format, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", fmt.Errorf("decode image for webp conversion: %w", err)
	}

	webpDestPath := filepath.Join(destDir, webpFilename)
	webpFile, err := os.OpenFile(webpDestPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return "", fmt.Errorf("create webp image file: %w", err)
	}

	lossless := format == "png" || format == "gif"
	if err := webputil.EncodeWebP(webpFile, img, lossless); err != nil {
		webpFile.Close()
		return "", fmt.Errorf("encode webp image: %w", err)
	}
	if err := webpFile.Close(); err != nil {
		return "", fmt.Errorf("close webp file: %w", err)
	}

	relOriginalPath, err := filepath.Rel(a.dataDir, originalDestPath)
	if err != nil {
		relOriginalPath = originalDestPath
	}
	relOriginalPath = filepath.ToSlash(relOriginalPath)

	relWebPPath, err := filepath.Rel(a.dataDir, webpDestPath)
	if err != nil {
		relWebPPath = webpDestPath
	}
	relWebPPath = filepath.ToSlash(relWebPPath)

	payload := map[string]interface{}{
		"path":          relWebPPath,
		"original_name": originalName,
		"saved_name":    webpFilename,
		"webp_path":     relWebPPath,
		"original_path": relOriginalPath,
	}
	runtime.EventsEmit(a.ctx, "image-imported", payload)
	a.logInfo(fmt.Sprintf("Image imported: %s -> webp=%s (original=%s)", originalName, relWebPPath, relOriginalPath))

	return relWebPPath, nil
}

// ImportCsvFile copies a CSV file into karte_data/data/csv
func (a *App) ImportCsvFile(src string) (string, error) {
	if src == "" {
		return "", fmt.Errorf("source path is required")
	}
	info, err := os.Stat(src)
	if err != nil {
		return "", fmt.Errorf("stat csv: %w", err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("csv path must be a file")
	}
	ext := strings.ToLower(filepath.Ext(src))
	if ext != ".csv" {
		return "", fmt.Errorf("file is not a CSV: %s", ext)
	}

	f, err := os.Open(src)
	if err != nil {
		return "", fmt.Errorf("open csv: %w", err)
	}
	defer f.Close()

	return a.importCsvFromReader(info.Name(), f)
}

// ImportCsvBase64 saves CSV content provided as base64 (used when native paths are not available).
func (a *App) ImportCsvBase64(filename, base64Data string) (string, error) {
	if filename == "" {
		return "", fmt.Errorf("filename is required")
	}
	if base64Data == "" {
		return "", fmt.Errorf("csv data is empty")
	}
	data, err := base64.StdEncoding.DecodeString(base64Data)
	if err != nil {
		return "", fmt.Errorf("decode csv data: %w", err)
	}
	return a.importCsvFromReader(filename, bytes.NewReader(data))
}

func (a *App) importCsvFromReader(originalName string, src io.Reader) (string, error) {
	if originalName == "" {
		return "", fmt.Errorf("original name is required")
	}

	destDir := filepath.Join(a.dataDir, "data", "csv")
	if err := os.MkdirAll(destDir, 0o755); err != nil {
		return "", fmt.Errorf("prepare csv dir: %w", err)
	}

	ext := strings.ToLower(filepath.Ext(originalName))
	base := audio.SanitizeFileName(strings.TrimSuffix(originalName, ext))
	if base == "" {
		base = "data"
	}
	filename := base + ".csv"

	// Check if file already exists, add number suffix if needed
	baseIndex := 1
	for {
		destPath := filepath.Join(destDir, filename)
		if _, err := os.Stat(destPath); os.IsNotExist(err) {
			break
		}
		filename = fmt.Sprintf("%s_%02d.csv", base, baseIndex)
		baseIndex++
	}

	destPath := filepath.Join(destDir, filename)
	out, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return "", fmt.Errorf("create csv file: %w", err)
	}
	if _, err := io.Copy(out, src); err != nil {
		out.Close()
		return "", fmt.Errorf("write csv file: %w", err)
	}
	if err := out.Close(); err != nil {
		return "", fmt.Errorf("close csv file: %w", err)
	}

	relPath, err := filepath.Rel(a.dataDir, destPath)
	if err != nil {
		relPath = destPath
	}
	relPath = filepath.ToSlash(relPath)

	payload := map[string]interface{}{
		"path": relPath,
		"name": filename,
	}
	runtime.EventsEmit(a.ctx, "csv-imported", payload)
	a.logInfo(fmt.Sprintf("CSV imported: %s -> %s", originalName, relPath))

	return relPath, nil
}

// GetCsvFile reads a CSV file and returns its content as a 2D array
func (a *App) GetCsvFile(path string) ([][]string, error) {
	absPath := filepath.Join(a.dataDir, filepath.FromSlash(path))
	f, err := os.Open(absPath)
	if err != nil {
		return nil, fmt.Errorf("open csv: %w", err)
	}
	defer f.Close()

	r := csv.NewReader(f)
	records, err := r.ReadAll()
	if err != nil {
		return nil, fmt.Errorf("read csv: %w", err)
	}

	return records, nil
}

// SaveCsvFile saves CSV content to a file
func (a *App) SaveCsvFile(path string, data [][]string) error {
	absPath := filepath.Join(a.dataDir, filepath.FromSlash(path))

	f, err := os.OpenFile(absPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return fmt.Errorf("create csv file: %w", err)
	}
	defer f.Close()

	w := csv.NewWriter(f)
	if err := w.WriteAll(data); err != nil {
		return fmt.Errorf("write csv: %w", err)
	}
	w.Flush()

	if err := w.Error(); err != nil {
		return fmt.Errorf("flush csv: %w", err)
	}

	return nil
}

// GetAudioFileURL returns a URL for the audio file that can be used in HTML audio elements.
// The audioPath should be relative to dataDir (e.g., "data/audio/xxx.wav").
// Returns a URL path that will be served by the HTTP handler.
func (a *App) GetAudioFileURL(audioPath string) (string, error) {
	if audioPath == "" {
		return "", fmt.Errorf("audio path is empty")
	}

	// Resolve to absolute path to verify file exists
	var absPath string
	if filepath.IsAbs(audioPath) {
		absPath = audioPath
	} else {
		// Assume relative to dataDir
		absPath = filepath.Join(a.dataDir, filepath.FromSlash(audioPath))
	}

	// Check if file exists
	info, err := os.Stat(absPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("audio file not found: %s", audioPath)
		}
		return "", fmt.Errorf("failed to stat audio file: %w", err)
	}

	// Return URL path that will be handled by the HTTP handler
	// The handler will serve files from /audio/ path
	urlPath := "/audio/" + filepath.ToSlash(audioPath)

	// Log file size for debugging
	a.logInfo(fmt.Sprintf("Audio file URL: %s (size: %d bytes)", urlPath, info.Size()))

	return urlPath, nil
}

// GetImageFileURL returns a URL for the image file that can be used in HTML img elements.
// The imagePath should be relative to dataDir (e.g., "data/image/xxx.png").
func (a *App) GetImageFileURL(imagePath string) (string, error) {
	if imagePath == "" {
		return "", fmt.Errorf("image path is empty")
	}

	var absPath string
	if filepath.IsAbs(imagePath) {
		absPath = imagePath
	} else {
		absPath = filepath.Join(a.dataDir, filepath.FromSlash(imagePath))
	}

	info, err := os.Stat(absPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("image file not found: %s", imagePath)
		}
		return "", fmt.Errorf("failed to stat image file: %w", err)
	}

	urlPath := "/image/" + filepath.ToSlash(imagePath)
	a.logInfo(fmt.Sprintf("Image file URL: %s (size: %d bytes)", urlPath, info.Size()))
	return urlPath, nil
}

// createAudioHandler creates an HTTP handler that serves audio files.
// This handler wraps the default asset handler and adds support for /audio/ paths.
func (a *App) createAssetHandler() http.Handler {
	// Get default asset handler
	defaultHandler := http.FileServer(http.FS(assets))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/audio/") {
			if a.serveMediaFile(w, r, "/audio/", "audio") {
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/image/") {
			if a.serveMediaFile(w, r, "/image/", "image") {
				return
			}
		}
		if strings.HasPrefix(r.URL.Path, "/pdf/") {
			if a.serveMediaFile(w, r, "/pdf/", "pdf") {
				return
			}
		}

		// For all other paths, use default asset handler
		defaultHandler.ServeHTTP(w, r)
	})
}

func (a *App) serveMediaFile(w http.ResponseWriter, r *http.Request, prefix, mediaType string) bool {
	relPath := strings.TrimPrefix(r.URL.Path, prefix)

	var absPath string
	if filepath.IsAbs(relPath) {
		absPath = relPath
	} else {
		absPath = filepath.Join(a.dataDir, filepath.FromSlash(relPath))
	}

	if a.isDecisionStoragePath(absPath) {
		http.NotFound(w, r)
		return true
	}
	a.logInfo(fmt.Sprintf("serveMediaFile: %s resolved path: %s", mediaType, absPath))

	info, err := os.Stat(absPath)
	if err != nil {
		if os.IsNotExist(err) {
			a.logError(fmt.Sprintf("serveMediaFile: %s file not found: %s (resolved: %s)", mediaType, relPath, absPath))
		} else {
			a.logError(fmt.Sprintf("serveMediaFile: %s stat error: %v (path: %s)", mediaType, err, absPath))
		}
		http.Error(w, fmt.Sprintf("%s file not found", strings.Title(mediaType)), http.StatusNotFound)
		return true
	}

	a.logInfo(fmt.Sprintf("serveMediaFile: %s file found: %s (size: %d bytes)", mediaType, absPath, info.Size()))

	file, err := os.Open(absPath)
	if err != nil {
		http.Error(w, fmt.Sprintf("Failed to open %s file", mediaType), http.StatusInternalServerError)
		return true
	}
	defer file.Close()

	ext := strings.ToLower(filepath.Ext(absPath))
	var mimeType string

	if mediaType == "audio" {
		switch ext {
		case ".wav":
			mimeType = "audio/wav"
		case ".mp3":
			mimeType = "audio/mpeg"
		case ".m4a":
			mimeType = "audio/mp4"
		case ".ogg":
			mimeType = "audio/ogg"
		default:
			mimeType = "audio/mpeg"
		}
	} else if mediaType == "pdf" {
		mimeType = "application/pdf"
	} else {
		switch ext {
		case ".jpg", ".jpeg":
			mimeType = "image/jpeg"
		case ".png":
			mimeType = "image/png"
		case ".gif":
			mimeType = "image/gif"
		case ".webp":
			mimeType = "image/webp"
		case ".svg":
			mimeType = "image/svg+xml"
		default:
			mimeType = "application/octet-stream"
		}
	}

	w.Header().Set("Content-Type", mimeType)
	w.Header().Set("Content-Length", fmt.Sprintf("%d", info.Size()))
	if mediaType == "audio" {
		w.Header().Set("Accept-Ranges", "bytes")
	}

	http.ServeContent(w, r, filepath.Base(absPath), info.ModTime(), file)
	return true
}

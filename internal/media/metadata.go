package media

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	fm "karte/internal/frontmatter"
	"karte/internal/webpchunk"

	"gopkg.in/yaml.v3"
)

// GetImageMetadata returns the YAML metadata associated with the provided image.
// If metadata file doesn't exist, it reads tags from WebP chunk and generates metadata.
func (s Service) GetImageMetadata(imagePath string) (string, error) {
	relImagePath, _, err := s.resolveImagePath(imagePath)
	if err != nil {
		return "", err
	}
	metaRelPath := metadataPathFromImage(relImagePath)
	metaAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(metaRelPath))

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
	imageAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(relImagePath))
	if strings.ToLower(filepath.Ext(relImagePath)) == ".webp" {
		webpTags, err := webpchunk.ReadTagsFromWebP(imageAbsPath)
		if err != nil {
			// Log error but continue (metadata file may still have tags)
			s.logError(fmt.Sprintf("Failed to read tags from WebP chunk: %v", err))
		} else if len(webpTags) > 0 {
			// Merge WebP tags with existing metadata tags
			existingTags := extractTagsFromMetadata(metadataMap)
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
func (s Service) GetImageSystemMetadata(imagePath string) (string, error) {
	relImagePath, _, err := s.resolveImagePath(imagePath)
	if err != nil {
		return "", err
	}
	imageAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(relImagePath))

	var metadata map[string]interface{}
	if strings.ToLower(filepath.Ext(relImagePath)) == ".webp" {
		if webClipMetadata, err := readWebClipMetadataChunk(imageAbsPath); err != nil {
			s.logError(fmt.Sprintf("Failed to read Web Clip metadata from WebP chunk: %v", err))
		} else if webClipMetadata != nil {
			metadata = webClipMetadata
		}
	}
	if metadata == nil && s.MetadataFromManifest != nil {
		metadata = s.MetadataFromManifest(relImagePath)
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
func (s Service) SaveImageMetadata(imagePath, yamlContent string) (bool, error) {
	if imagePath == "" {
		return false, fmt.Errorf("image path is required")
	}

	relImagePath, _, err := s.resolveImagePath(imagePath)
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
	metaAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(metaRelPath))

	if err := os.MkdirAll(filepath.Dir(metaAbsPath), 0o755); err != nil {
		return false, fmt.Errorf("prepare metadata directory: %w", err)
	}

	if err := os.WriteFile(metaAbsPath, []byte(yamlContent), 0o644); err != nil {
		return false, fmt.Errorf("write metadata file: %w", err)
	}

	// Extract tags from metadata and save to WebP chunk
	tags := extractTagsFromMetadata(metadataMap)
	// Check if the image is a WebP file
	imageAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(relImagePath))
	if strings.ToLower(filepath.Ext(relImagePath)) == ".webp" {
		if err := webpchunk.WriteTagsToWebP(imageAbsPath, tags); err != nil {
			// Log error but don't fail the operation (metadata file is already saved)
			s.logError(fmt.Sprintf("Failed to write tags to WebP chunk: %v", err))
		} else {
			s.logInfo(fmt.Sprintf("Saved tags to WebP chunk: %v", tags))
		}
	}

	s.logInfo(fmt.Sprintf("Saved image metadata: %s", metaRelPath))
	return true, nil
}

// SaveImageSystemMetadata writes privileged metadata to the KMTD WebP chunk.
// Permission checks will be added here when the authorization model exists.
func (s Service) SaveImageSystemMetadata(imagePath, metadataContent string) (bool, error) {
	if imagePath == "" {
		return false, fmt.Errorf("image path is required")
	}

	relImagePath, _, err := s.resolveImagePath(imagePath)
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

	imageAbsPath := filepath.Join(s.DataDir, filepath.FromSlash(relImagePath))
	if err := webpchunk.WriteMetadataToWebP(imageAbsPath, jsonBytes); err != nil {
		return false, fmt.Errorf("write system metadata chunk: %w", err)
	}
	s.logInfo(fmt.Sprintf("Saved image system metadata to KMTD chunk: %s", relImagePath))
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

// extractTagsFromMetadata extracts tags from metadata map
// Supports both string (comma-separated) and array formats
func extractTagsFromMetadata(metadataMap map[string]interface{}) []string {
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

func (s Service) resolveImagePath(imagePath string) (string, string, error) {
	if imagePath == "" {
		return "", "", fmt.Errorf("image path is empty")
	}

	if filepath.IsAbs(imagePath) {
		rel, err := filepath.Rel(s.DataDir, imagePath)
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
	abs := filepath.Join(s.DataDir, filepath.FromSlash(cleanRel))
	return cleanRel, abs, nil
}

func readWebClipMetadataChunk(webpAbs string) (map[string]interface{}, error) {
	data, err := webpchunk.ReadMetadataFromWebP(webpAbs)
	if err != nil {
		return nil, err
	}
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, nil
	}
	var metadata map[string]interface{}
	if err := json.Unmarshal(data, &metadata); err != nil {
		return nil, fmt.Errorf("parse Web Clip metadata chunk: %w", err)
	}
	return metadata, nil
}

// Package media manages the gallery, imports, metadata, and media delivery.
package media

import (
	"fmt"

	"karte/internal/screenshot"
)

// Service manages media stored under the data directory.
type Service struct {
	DataDir string

	IsDecisionStoragePath func(string) bool
	MetadataFromManifest  func(string) map[string]interface{}
	LogInfo               func(string)
	LogError              func(string)
	Emit                  func(string, map[string]interface{})
}

func (s Service) isDecisionPath(path string) bool {
	return s.IsDecisionStoragePath != nil && s.IsDecisionStoragePath(path)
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

func (s Service) emit(event string, payload map[string]interface{}) {
	if s.Emit != nil {
		s.Emit(event, payload)
	}
}

// CaptureScreenInteractive captures a screenshot using the platform-specific
// implementation and stores it under karte_data/data/image as a WebP file.
// It returns the image path relative to dataDir (e.g. "data/image/xxx.webp").
func (s Service) CaptureScreenInteractive() (string, error) {
	s.logInfo("CaptureScreenInteractive: start")
	path, err := screenshot.CaptureScreenInteractive(s.DataDir)
	if err != nil {
		s.logError(fmt.Sprintf("CaptureScreenInteractive failed: %v", err))
		return "", err
	}

	s.logInfo(fmt.Sprintf("CaptureScreenInteractive: saved screenshot to %s", path))
	return path, nil
}

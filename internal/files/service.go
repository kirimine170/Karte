// Package files manages documents and the file list under the data directory.
package files

import (
	"time"

	gitvcs "karte/internal/git"
)

// Service uses App hooks for integrations outside the file package.
type Service struct {
	DataDir        string
	EphyConfigRoot string
	VCS            *gitvcs.VCS

	IsDecisionStoragePath func(string) bool
	BuildSite             func() error
	ExperimentFiguresKey  string
	MoveExperimentReport  func(oldPath, newPath, oldAbs, newAbs string, content []byte, metadata any) ([]string, error)
	DecodeLinks           func([]byte) ([]LinkEdge, error)

	ConflictDetected func(*gitvcs.ConflictInfo)
	FileChanged      func(string)
	FileRenamed      func(oldPath, newPath, docID string)

	LogInfo    func(string)
	LogError   func(string)
	LogPrivate func(string)
}

// FileItem is a Markdown or PDF entry in the file list.
type FileItem struct {
	Path       string
	Title      string
	ModTime    time.Time
	SearchText string
}

func (s Service) buildSite() error {
	if s.BuildSite != nil {
		return s.BuildSite()
	}
	return nil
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

func (s Service) logPrivate(message string) {
	if s.LogPrivate != nil {
		s.LogPrivate(message)
	}
}

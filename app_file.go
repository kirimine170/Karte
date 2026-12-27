package main

import (
	"encoding/json"
	"strings"

	"karte/internal/files"
	gitvcs "karte/internal/git"
	"karte/internal/personalsync"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (a *App) filesService() files.Service {
	service := files.Service{
		DataDir:               a.dataDir,
		EphyConfigRoot:        a.ephyV2ConfigRoot,
		VCS:                   a.vcs,
		IsDecisionStoragePath: a.isDecisionStoragePath,
		BuildSite:             a.BuildSite,
		ExperimentFiguresKey:  experimentFiguresKey,
		MoveExperimentReport:  a.moveExperimentReport,
		DecodeLinks:           decodeFileLinks,
		LogInfo:               a.logInfo,
		LogError:              a.logError,
		LogPrivate:            a.logPrivate,
	}
	if a.ctx != nil {
		service.ConflictDetected = func(conflict *gitvcs.ConflictInfo) {
			runtime.EventsEmit(a.ctx, "conflict-detected", conflict)
		}
		service.FileChanged = func(path string) {
			runtime.EventsEmit(a.ctx, "file-changed", path)
		}
		service.FileRenamed = func(oldPath, newPath, docID string) {
			runtime.EventsEmit(a.ctx, "file-renamed", map[string]interface{}{
				"oldPath": oldPath,
				"newPath": newPath,
				"docId":   docID,
			})
		}
	}
	return service
}

func decodeFileLinks(data []byte) ([]files.LinkEdge, error) {
	var edges []GraphEdge
	if err := json.Unmarshal(data, &edges); err != nil {
		return nil, err
	}
	links := make([]files.LinkEdge, len(edges))
	for i, edge := range edges {
		links[i] = files.LinkEdge{
			Source:      edge.Source,
			SourceDocID: edge.SourceDocID,
			TargetDocID: edge.TargetDocID,
		}
	}
	return links, nil
}

// GetFileList includes the connected Personal account only in the editor.
func (a *App) GetFileList() []FileItem {
	result := a.contentFiles()
	notes, err := a.personal.EditorNotes(a.dataDir)
	if err != nil {
		a.logError("Personal note list unavailable")
		return result
	}
	for _, note := range notes {
		result = append(result, FileItem{Path: note.Path, Title: note.Title, SearchText: note.Body, ModTime: note.ModTime})
	}
	return result
}

func (a *App) contentFiles() []FileItem {
	items := a.filesService().GetFileList()
	if items == nil {
		return nil
	}
	result := make([]FileItem, len(items))
	for i, item := range items {
		result[i] = FileItem(item)
	}
	return result
}

// CreateNewFile creates a new Markdown file in the content directory.
func (a *App) CreateNewFile(filename string) (bool, error) {
	return a.filesService().CreateNewFile(filename)
}

// LoadFile loads a Markdown file or returns empty content for a PDF.
func (a *App) LoadFile(path string) (string, error) {
	if strings.HasPrefix(path, personalsync.EditorPrefix) {
		return a.personal.LoadBody(a.dataDir, path)
	}
	return a.filesService().LoadFile(path)
}

// saveFileBeforeReplace allows tests to inject an error at the atomic replace.
var saveFileBeforeReplace func(string) error

// SaveFile saves content to a Markdown file.
func (a *App) SaveFile(path, content string) error {
	return a.saveFile(path, content, nil)
}

func (a *App) saveFile(path, content string, assets []string) error {
	return a.filesService().SaveFile(path, content, assets, saveFileBeforeReplace)
}

// ResolveConflict resolves a file conflict using the specified strategy.
func (a *App) ResolveConflict(path, strategy string) error {
	return a.filesService().ResolveConflict(path, strategy)
}

func (a *App) resolveContentPath(path string) (string, bool) {
	return a.filesService().ResolveContentPath(path)
}

func (a *App) ensureDocID(content string) (string, string, error) {
	return a.filesService().EnsureDocID(content)
}

// RenameFile renames a Markdown file and updates its references.
func (a *App) RenameFile(oldPath, newPath string) error {
	return a.filesService().RenameFile(oldPath, newPath)
}

package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	boardpkg "karte/internal/board"
	"karte/internal/docid"
	gitvcs "karte/internal/git"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (a *App) LoadBoard(path string) (*boardpkg.Document, error) {
	content, err := a.LoadFile(path)
	if err != nil {
		return nil, err
	}

	doc, err := boardpkg.Parse(path, string(content))
	if err != nil {
		return nil, err
	}

	return doc, nil
}

func (a *App) SaveBoard(path string, doc boardpkg.Document) (*boardpkg.Document, error) {
	doc.Path = path
	return a.saveBoardDocument(&doc)
}

func (a *App) CreateBoardForResource(path string) (*boardpkg.Document, error) {
	resourcePath := filepath.ToSlash(strings.TrimSpace(path))
	if resourcePath == "" {
		return nil, fmt.Errorf("resource path is required")
	}

	boardPath := boardPathForResource(resourcePath)
	if strings.HasSuffix(strings.ToLower(resourcePath), ".board.md") {
		boardPath = resourcePath
	}

	if absPath, ok := a.resolveContentPath(boardPath); ok {
		if _, err := os.Stat(absPath); err == nil {
			return a.LoadBoard(boardPath)
		}
	}

	now := time.Now().Format("2006-01-02")
	doc := &boardpkg.Document{
		Path:    boardPath,
		Title:   strings.TrimSuffix(filepath.Base(boardPath), ".board.md"),
		Type:    boardpkg.BoardType,
		Version: 1,
		Created: now,
		Updated: now,
		Tags:    []string{"corkboard"},
		Cards:   []boardpkg.Card{},
		Edges:   []boardpkg.Edge{},
		Layout: boardpkg.Layout{
			Cards: map[string]boardpkg.CardLayout{},
			Viewport: boardpkg.Viewport{
				X:    0,
				Y:    0,
				Zoom: 1,
			},
		},
	}

	if !strings.HasSuffix(strings.ToLower(resourcePath), ".board.md") {
		doc.Cards = append(doc.Cards, boardpkg.Card{
			ID:        "card:resource-001",
			Type:      "resource",
			Title:     resourceCardTitle(resourcePath),
			Source:    resourcePath,
			CreatedBy: "user",
			Body:      fmt.Sprintf("Linked resource: %s", resourcePath),
		})
		doc.Layout.Cards["card:resource-001"] = boardpkg.CardLayout{
			X:      120,
			Y:      80,
			Width:  320,
			Height: 180,
		}
	}

	return a.saveBoardDocument(doc)
}

func (a *App) GetBoardResourceCandidates(boardPath string) []FileItem {
	files := a.contentFiles()
	result := make([]FileItem, 0, len(files))
	for _, file := range files {
		if file.Path == boardPath {
			continue
		}
		result = append(result, file)
	}
	return result
}

func (a *App) saveBoardDocument(doc *boardpkg.Document) (*boardpkg.Document, error) {
	if doc == nil {
		return nil, fmt.Errorf("board document is nil")
	}

	if doc.Path == "" {
		return nil, fmt.Errorf("board path is required")
	}

	absPath, ok := a.resolveContentPath(doc.Path)
	if !ok {
		return nil, fmt.Errorf("invalid board path: %s", doc.Path)
	}

	now := time.Now().Format("2006-01-02")
	if doc.Type == "" {
		doc.Type = boardpkg.BoardType
	}
	if doc.Title == "" {
		doc.Title = strings.TrimSuffix(filepath.Base(doc.Path), ".board.md")
	}
	if doc.Version == 0 {
		doc.Version = 1
	}
	if doc.Created == "" {
		doc.Created = now
	}
	doc.Updated = now
	if doc.DocID == "" {
		generated, err := docid.GenerateDocID(filepath.Join(a.dataDir, ".mdsys", "doc_seq.json"))
		if err != nil {
			return nil, fmt.Errorf("failed to generate board doc_id: %w", err)
		}
		doc.DocID = "board:" + generated[:12]
	}
	if doc.Layout.Cards == nil {
		doc.Layout.Cards = map[string]boardpkg.CardLayout{}
	}
	if doc.Layout.Viewport.Zoom == 0 {
		doc.Layout.Viewport.Zoom = 1
	}
	if doc.Tags == nil {
		doc.Tags = []string{}
	}

	content, err := boardpkg.Serialize(doc)
	if err != nil {
		return nil, err
	}

	var oldHash string
	if existing, err := os.ReadFile(absPath); err == nil {
		oldHash = gitvcs.CalculateHash(string(existing))
	}

	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return nil, fmt.Errorf("failed to create board directory: %w", err)
	}
	if err := os.WriteFile(absPath, []byte(content), 0o644); err != nil {
		return nil, fmt.Errorf("failed to save board file: %w", err)
	}

	newHash := gitvcs.CalculateHash(content)
	if a.vcs != nil && oldHash != newHash {
		relPath, err := filepath.Rel(a.dataDir, absPath)
		if err == nil {
			commitMessage := fmt.Sprintf("Update board: %s", doc.Path)
			if err := a.vcs.CommitFile(relPath, commitMessage); err != nil {
				a.logError(fmt.Sprintf("Failed to commit board file to git: %v", err))
			}
		}
	}

	if err := a.BuildSite(); err != nil {
		a.logError("site build failed after board save")
	}
	runtime.EventsEmit(a.ctx, "file-changed", doc.Path)

	saved, err := boardpkg.Parse(doc.Path, content)
	if err != nil {
		return nil, err
	}
	return saved, nil
}

func boardPathForResource(path string) string {
	normalized := filepath.ToSlash(strings.TrimSpace(path))
	if strings.HasSuffix(strings.ToLower(normalized), ".board.md") {
		return normalized
	}
	ext := filepath.Ext(normalized)
	if ext == "" {
		return normalized + ".board.md"
	}
	base := strings.TrimSuffix(normalized, ext)
	return base + ".board.md"
}

func resourceCardTitle(path string) string {
	base := filepath.Base(path)
	ext := filepath.Ext(base)
	if ext == "" {
		return base
	}
	return strings.TrimSuffix(base, ext)
}

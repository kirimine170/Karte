package main

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"strings"

	"karte/internal/audio"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

// ImportPdfFile copies a PDF file into karte_data/content.
func (a *App) ImportPdfFile(src string) (string, error) {
	if src == "" {
		return "", fmt.Errorf("source path is required")
	}
	info, err := os.Stat(src)
	if err != nil {
		return "", fmt.Errorf("stat pdf: %w", err)
	}
	if info.IsDir() {
		return "", fmt.Errorf("pdf path must be a file")
	}
	ext := strings.ToLower(filepath.Ext(src))
	if ext != ".pdf" {
		return "", fmt.Errorf("file is not a PDF: %s", ext)
	}
	f, err := os.Open(src)
	if err != nil {
		return "", fmt.Errorf("open pdf: %w", err)
	}
	defer f.Close()
	return a.importPdfFromReader(info.Name(), f)
}

// ImportPdfBase64 saves PDF content provided as base64 (used when native paths are not available).
func (a *App) ImportPdfBase64(filename, base64Data string) (string, error) {
	if filename == "" {
		return "", fmt.Errorf("filename is required")
	}
	if base64Data == "" {
		return "", fmt.Errorf("pdf data is empty")
	}
	data, err := base64.StdEncoding.DecodeString(base64Data)
	if err != nil {
		return "", fmt.Errorf("decode pdf data: %w", err)
	}
	return a.importPdfFromReader(filename, bytes.NewReader(data))
}

func (a *App) importPdfFromReader(originalName string, src io.Reader) (string, error) {
	if originalName == "" {
		return "", fmt.Errorf("original name is required")
	}
	ext := strings.ToLower(filepath.Ext(originalName))
	if ext != ".pdf" {
		return "", fmt.Errorf("unsupported file format: %s", ext)
	}

	// Save PDF to content directory
	contentDir := filepath.Join(a.dataDir, "content")
	if err := os.MkdirAll(contentDir, 0o755); err != nil {
		return "", fmt.Errorf("prepare content dir: %w", err)
	}

	base := strings.TrimSuffix(originalName, ext)
	base = audio.SanitizeFileName(base)
	if base == "" {
		base = "document"
	}
	filename := base + ext

	// Check if file already exists, add number suffix if needed
	baseIndex := 1
	for {
		destPath := filepath.Join(contentDir, filename)
		if _, err := os.Stat(destPath); os.IsNotExist(err) {
			break
		}
		filename = fmt.Sprintf("%s_%02d%s", base, baseIndex, ext)
		baseIndex++
	}

	destPath := filepath.Join(contentDir, filename)
	out, err := os.OpenFile(destPath, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0644)
	if err != nil {
		return "", fmt.Errorf("create pdf file: %w", err)
	}
	if _, err := io.Copy(out, src); err != nil {
		out.Close()
		return "", fmt.Errorf("write pdf file: %w", err)
	}
	if err := out.Close(); err != nil {
		return "", fmt.Errorf("close pdf file: %w", err)
	}

	relPath, err := filepath.Rel(a.dataDir, destPath)
	if err != nil {
		relPath = destPath
	}
	relPath = filepath.ToSlash(relPath)

	payload := map[string]interface{}{
		"path":          relPath,
		"original_name": originalName,
		"saved_name":    filename,
	}
	runtime.EventsEmit(a.ctx, "pdf-imported", payload)
	a.logInfo(fmt.Sprintf("PDF imported: %s -> %s", originalName, relPath))

	return relPath, nil
}

func (a *App) openPDFInViewer(pdfPath string) error {
	pdfPath = strings.TrimSpace(pdfPath)
	if pdfPath == "" {
		return fmt.Errorf("empty pdf path")
	}
	pathToOpen, err := filepath.Abs(filepath.Clean(pdfPath))
	if err != nil {
		return fmt.Errorf("abs pdf: %w", err)
	}
	info, err := os.Stat(pathToOpen)
	if err != nil {
		return fmt.Errorf("stat pdf: %w", err)
	}
	if info.IsDir() {
		return fmt.Errorf("pdf path is directory: %s", pathToOpen)
	}
	if strings.ToLower(filepath.Ext(pathToOpen)) != ".pdf" {
		return fmt.Errorf("not a pdf file: %s", pathToOpen)
	}
	a.logInfo("Opening exported PDF with default app")
	if err := openPDFWithDefaultApp(pathToOpen); err != nil {
		return fmt.Errorf("open pdf: %w", err)
	}
	return nil
}

// GetPdfFileURL returns a URL for the PDF file that can be used in HTML embed/iframe elements.
// The pdfPath should be relative to dataDir (e.g., "content/example.pdf").
func (a *App) GetPdfFileURL(pdfPath string) (string, error) {
	if pdfPath == "" {
		return "", fmt.Errorf("pdf path is empty")
	}

	var absPath string
	if filepath.IsAbs(pdfPath) {
		absPath = pdfPath
	} else {
		absPath = filepath.Join(a.dataDir, filepath.FromSlash(pdfPath))
	}

	info, err := os.Stat(absPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("pdf file not found: %s", pdfPath)
		}
		return "", fmt.Errorf("failed to stat pdf file: %w", err)
	}

	urlPath := (&url.URL{Path: "/pdf/" + filepath.ToSlash(pdfPath)}).EscapedPath()
	a.logInfo(fmt.Sprintf("PDF file URL: %s (size: %d bytes)", urlPath, info.Size()))
	return urlPath, nil
}

// RenamePdfFile renames a PDF file under content/ without doc_id or link updates.
// This is intentionally simpler than RenameFile, as PDFs are not part of the markdown link graph.
func (a *App) RenamePdfFile(oldPath, newPath string) error {
	// Basic validation: paths must be under content/ and have .pdf extension
	if !strings.HasPrefix(oldPath, "content/") {
		return fmt.Errorf("old path must be under content/: %s", oldPath)
	}
	if !strings.HasPrefix(newPath, "content/") {
		return fmt.Errorf("new path must be under content/: %s", newPath)
	}

	oldExt := strings.ToLower(filepath.Ext(oldPath))
	newExt := strings.ToLower(filepath.Ext(newPath))
	if oldExt != ".pdf" || newExt != ".pdf" {
		return fmt.Errorf("both old and new paths must have .pdf extension")
	}

	// Resolve to absolute paths safely
	oldAbsPath, ok := a.resolveContentPath(oldPath)
	if !ok {
		return fmt.Errorf("invalid old path: %s", oldPath)
	}

	newAbsPath, ok := a.resolveContentPath(newPath)
	if !ok {
		return fmt.Errorf("invalid new path: %s", newPath)
	}

	// Check if old file exists
	if _, err := os.Stat(oldAbsPath); os.IsNotExist(err) {
		return fmt.Errorf("file does not exist: %s", oldPath)
	}

	// Check if new file already exists
	if _, err := os.Stat(newAbsPath); err == nil {
		return fmt.Errorf("target file already exists: %s", newPath)
	}

	a.logInfo(fmt.Sprintf("Renaming PDF %s -> %s", oldPath, newPath))

	// Ensure new directory exists
	if err := os.MkdirAll(filepath.Dir(newAbsPath), 0755); err != nil {
		return fmt.Errorf("failed to create directory: %v", err)
	}

	// Move file
	if err := os.Rename(oldAbsPath, newAbsPath); err != nil {
		return fmt.Errorf("failed to rename pdf file: %v", err)
	}

	return nil
}

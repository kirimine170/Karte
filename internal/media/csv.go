package media

import (
	"bytes"
	"encoding/base64"
	"encoding/csv"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"karte/internal/audio"
)

// ImportCsvFile copies a CSV file into karte_data/data/csv
func (s Service) ImportCsvFile(src string) (string, error) {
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

	return s.importCsvFromReader(info.Name(), f)
}

// ImportCsvBase64 saves CSV content provided as base64 (used when native paths are not available).
func (s Service) ImportCsvBase64(filename, base64Data string) (string, error) {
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
	return s.importCsvFromReader(filename, bytes.NewReader(data))
}

func (s Service) importCsvFromReader(originalName string, src io.Reader) (string, error) {
	if originalName == "" {
		return "", fmt.Errorf("original name is required")
	}

	destDir := filepath.Join(s.DataDir, "data", "csv")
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

	relPath, err := filepath.Rel(s.DataDir, destPath)
	if err != nil {
		relPath = destPath
	}
	relPath = filepath.ToSlash(relPath)

	payload := map[string]interface{}{
		"path": relPath,
		"name": filename,
	}
	s.emit("csv-imported", payload)
	s.logInfo(fmt.Sprintf("CSV imported: %s -> %s", originalName, relPath))

	return relPath, nil
}

// GetCsvFile reads a CSV file and returns its content as a 2D array
func (s Service) GetCsvFile(path string) ([][]string, error) {
	absPath := filepath.Join(s.DataDir, filepath.FromSlash(path))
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
func (s Service) SaveCsvFile(path string, data [][]string) error {
	absPath := filepath.Join(s.DataDir, filepath.FromSlash(path))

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

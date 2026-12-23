package media

import (
	"bytes"
	"encoding/base64"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode"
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
	if !strings.EqualFold(filepath.Ext(filename), ".csv") {
		return "", fmt.Errorf("file is not a CSV: %q", filename)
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

	fileMu.Lock()
	defer fileMu.Unlock()

	const destDir = "data/csv"
	root, err := os.OpenRoot(s.DataDir)
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := prepareMediaDir(root, destDir); err != nil {
		return "", err
	}

	ext := filepath.Ext(originalName)
	base := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(`/\:<>"|?*)`, r) {
			return '-'
		}
		return r
	}, strings.ToLower(strings.TrimSuffix(originalName, ext)))
	base = strings.TrimSpace(base)
	if base == "" {
		base = "audio"
	}
	if !validName(base + ".csv") {
		base = "_" + base
	}
	filename := base + ".csv"

	// Check if file already exists, add number suffix if needed
	baseIndex := 1
	for {
		destPath := path.Join(destDir, filename)
		if _, err := root.Lstat(destPath); os.IsNotExist(err) {
			break
		} else if err != nil {
			return "", err
		}
		filename = fmt.Sprintf("%s_%02d.csv", base, baseIndex)
		baseIndex++
	}

	destPath := path.Join(destDir, filename)
	if err := writeImportedFile(root, destPath, src); err != nil {
		return "", fmt.Errorf("write csv file: %w", err)
	}

	relPath := destPath

	payload := map[string]interface{}{
		"path": relPath,
		"name": filename,
	}
	s.emit("csv-imported", payload)
	s.logInfo(fmt.Sprintf("CSV imported: %s -> %s", originalName, relPath))

	return relPath, nil
}

// GetCsvFile reads CSV paths relative to the data root.
func (s Service) GetCsvFile(name string) ([][]string, error) {
	fileMu.Lock()
	defer fileMu.Unlock()
	root, err := os.OpenRoot(s.DataDir)
	if err != nil {
		return nil, err
	}
	defer root.Close()
	name, err = resolveCsvRead(root, name)
	if err != nil {
		return nil, err
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	r := csv.NewReader(f)
	r.FieldsPerRecord = -1
	return r.ReadAll()
}

func resolveCsvRead(root *os.Root, name string) (string, error) {
	name = filepath.ToSlash(name)
	if !strings.EqualFold(path.Ext(name), ".csv") || !filepath.IsLocal(name) ||
		strings.ContainsAny(name, `\:`) || strings.IndexFunc(name, unicode.IsControl) >= 0 {
		return "", fmt.Errorf("invalid CSV path: %q", name)
	}
	for _, part := range strings.Split(name, "/") {
		if part == ".." {
			return "", fmt.Errorf("invalid CSV path: %q", name)
		}
	}

	info, err := root.Stat(name)
	if errors.Is(err, fs.ErrNotExist) && !strings.Contains(name, "/") {
		// Bare gallery names also refer to the shared CSV directory.
		if _, linkErr := root.Lstat(name); errors.Is(linkErr, fs.ErrNotExist) {
			if managed, nameErr := csvName(name); nameErr == nil {
				name = managed
				info, err = root.Stat(name)
			}
		}
	}
	if err != nil {
		return "", err
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("not a regular CSV file: %s", name)
	}
	return path.Clean(name), nil
}

// SaveCsvFile replaces a CSV or creates it in the shared CSV directory.
func (s Service) SaveCsvFile(name string, data [][]string) error {
	name, err := csvName(name)
	if err != nil {
		return err
	}
	var buffer bytes.Buffer
	if err := csv.NewWriter(&buffer).WriteAll(data); err != nil {
		return err
	}

	fileMu.Lock()
	defer fileMu.Unlock()
	root, err := os.OpenRoot(s.DataDir)
	if err != nil {
		return err
	}
	defer root.Close()
	if err := prepareMediaDir(root, "data/csv"); err != nil {
		return err
	}
	mode := fs.FileMode(0o644)
	if info, err := fileInfo(root, name); err == nil {
		mode = info.Mode().Perm()
	} else if !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	return replaceFile(root, name, buffer.Bytes(), mode)
}

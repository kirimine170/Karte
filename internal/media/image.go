package media

import (
	"bytes"
	"encoding/base64"
	"errors"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	"io"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"

	"karte/internal/audio"
	"karte/internal/webputil"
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

// ImportImageFile copies an image file into karte_data/data/image.
func (s Service) ImportImageFile(src string) (string, error) {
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
	return s.importImageFromReader(info.Name(), f)
}

// ImportImageBase64 saves image content provided as base64 (used when native paths are not available).
func (s Service) ImportImageBase64(filename, base64Data string) (string, error) {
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
	return s.importImageFromReader(filename, bytes.NewReader(data))
}

func (s Service) importImageFromReader(originalName string, src io.Reader) (string, error) {
	if originalName == "" {
		return "", fmt.Errorf("original name is required")
	}
	if !isSupportedImageExt(originalName) {
		return "", fmt.Errorf("unsupported image format: %s", filepath.Ext(originalName))
	}

	fileMu.Lock()
	defer fileMu.Unlock()

	const destDir = "data/image"
	root, err := os.OpenRoot(s.DataDir)
	if err != nil {
		return "", err
	}
	defer root.Close()
	if err := prepareMediaDir(root, destDir); err != nil {
		return "", err
	}

	originalExt := filepath.Ext(originalName)
	ext := strings.ToLower(originalExt)
	base := sanitizeImageBaseName(strings.TrimSuffix(originalName, originalExt))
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
		taken := false
		dest := path.Join(destDir, webpFilename)
		for _, candidate := range append([]string{dest, sourceMarker(dest), sourceName(dest)}, imageCompanions(dest)...) {
			if _, err := root.Lstat(candidate); err == nil {
				taken = true
				break
			} else if !os.IsNotExist(err) {
				return "", err
			}
		}
		if !taken {
			break
		}
		baseIndex++
	}

	img, format, err := image.Decode(bytes.NewReader(data))
	if err != nil {
		return "", fmt.Errorf("decode image for webp conversion: %w", err)
	}
	var encoded bytes.Buffer
	if err := webputil.EncodeWebP(&encoded, img, format == "png" || format == "gif"); err != nil {
		return "", fmt.Errorf("encode webp image: %w", err)
	}

	originalDestPath := path.Join(destDir, originalFilename)
	if err := writeImportedFile(root, originalDestPath, bytes.NewReader(data)); err != nil {
		return "", fmt.Errorf("write original image file: %w", err)
	}
	webpDestPath := path.Join(destDir, webpFilename)
	if err := writeImportedFile(root, webpDestPath, &encoded); err != nil {
		return "", fmt.Errorf("write webp image: %w", errors.Join(err, root.Remove(originalDestPath)))
	}

	if ext == ".webp" {
		marker := sourceHash(data)
		if err := writeImportedFile(root, sourceMarker(webpDestPath), strings.NewReader(marker)); err != nil {
			return "", fmt.Errorf("write image source marker: %w",
				errors.Join(err, root.Remove(webpDestPath), root.Remove(originalDestPath)))
		}
	}
	relOriginalPath := filepath.ToSlash(originalDestPath)
	relWebPPath := filepath.ToSlash(webpDestPath)

	payload := map[string]interface{}{
		"path":          relWebPPath,
		"original_name": originalName,
		"saved_name":    webpFilename,
		"webp_path":     relWebPPath,
		"original_path": relOriginalPath,
	}
	s.emit("image-imported", payload)
	s.logInfo(fmt.Sprintf("Image imported: %s -> webp=%s (original=%s)", originalName, relWebPPath, relOriginalPath))

	return relWebPPath, nil
}

func writeImportedFile(root *os.Root, name string, source io.Reader) error {
	file, err := root.OpenFile(name, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o644)
	if err != nil {
		return err
	}
	_, err = io.Copy(file, source)
	err = errors.Join(err, file.Close())
	if err != nil {
		return errors.Join(err, root.Remove(name))
	}
	return nil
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

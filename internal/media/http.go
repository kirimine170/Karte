package media

import (
	"fmt"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
)

// GetAudioFileURL returns a URL for the audio file that can be used in HTML audio elements.
// The audioPath should be relative to dataDir (e.g., "data/audio/xxx.wav").
// Returns a URL path that will be served by the HTTP handler.
func (s Service) GetAudioFileURL(audioPath string) (string, error) {
	if audioPath == "" {
		return "", fmt.Errorf("audio path is empty")
	}

	// Resolve to absolute path to verify file exists
	var absPath string
	if filepath.IsAbs(audioPath) {
		absPath = audioPath
	} else {
		// Assume relative to dataDir
		absPath = filepath.Join(s.DataDir, filepath.FromSlash(audioPath))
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
	s.logInfo(fmt.Sprintf("Audio file URL: %s (size: %d bytes)", urlPath, info.Size()))

	return urlPath, nil
}

// GetImageFileURL returns a URL for the image file that can be used in HTML img elements.
// The imagePath should be relative to dataDir (e.g., "data/image/xxx.png").
func (s Service) GetImageFileURL(imagePath string) (string, error) {
	if imagePath == "" {
		return "", fmt.Errorf("image path is empty")
	}

	var absPath string
	if filepath.IsAbs(imagePath) {
		absPath = imagePath
	} else {
		absPath = filepath.Join(s.DataDir, filepath.FromSlash(imagePath))
	}

	info, err := os.Stat(absPath)
	if err != nil {
		if os.IsNotExist(err) {
			return "", fmt.Errorf("image file not found: %s", imagePath)
		}
		return "", fmt.Errorf("failed to stat image file: %w", err)
	}

	urlPath := (&url.URL{Path: "/image/" + filepath.ToSlash(imagePath)}).EscapedPath()
	s.logInfo(fmt.Sprintf("Image file URL: %s (size: %d bytes)", urlPath, info.Size()))
	return urlPath, nil
}

// ServeFile serves a request for one of the media routes.
func (s Service) ServeFile(w http.ResponseWriter, r *http.Request, prefix, mediaType string) {
	relPath := strings.TrimPrefix(r.URL.Path, prefix)

	var absPath string
	if filepath.IsAbs(relPath) {
		absPath = relPath
	} else {
		absPath = filepath.Join(s.DataDir, filepath.FromSlash(relPath))
	}

	if s.isDecisionPath(absPath) {
		http.NotFound(w, r)
		return
	}
	s.logInfo(fmt.Sprintf("serveMediaFile: %s resolved path: %s", mediaType, absPath))

	info, err := os.Stat(absPath)
	if err != nil {
		if os.IsNotExist(err) {
			s.logError(fmt.Sprintf("serveMediaFile: %s file not found: %s (resolved: %s)", mediaType, relPath, absPath))
		} else {
			s.logError(fmt.Sprintf("serveMediaFile: %s stat error: %v (path: %s)", mediaType, err, absPath))
		}
		http.Error(w, fmt.Sprintf("%s file not found", strings.Title(mediaType)), http.StatusNotFound)
		return
	}

	s.logInfo(fmt.Sprintf("serveMediaFile: %s file found: %s (size: %d bytes)", mediaType, absPath, info.Size()))

	file, err := os.Open(absPath)
	if err != nil {
		http.Error(w, fmt.Sprintf("Failed to open %s file", mediaType), http.StatusInternalServerError)
		return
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
}

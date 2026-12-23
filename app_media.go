package main

import (
	"fmt"
	"net/http"
	"strings"

	"karte/internal/media"

	"github.com/wailsapp/wails/v2/pkg/runtime"
)

func (a *App) mediaService() media.Service {
	service := media.Service{
		DataDir:               a.dataDir,
		IsDecisionStoragePath: a.isDecisionStoragePath,
		MetadataFromManifest:  a.webClipMetadataFromManifest,
		LogInfo:               a.logInfo,
		LogError:              a.logError,
	}
	if a.ctx != nil {
		service.Emit = func(event string, payload map[string]interface{}) {
			runtime.EventsEmit(a.ctx, event, payload)
		}
	}
	return service
}

// CaptureScreenInteractive captures a screenshot using the platform-specific
// implementation and stores it under karte_data/data/image as a WebP file.
// It returns the image path relative to dataDir (e.g. "data/image/xxx.webp").
func (a *App) CaptureScreenInteractive() (string, error) {
	if a == nil {
		return "", fmt.Errorf("app is not initialized")
	}
	if a.dataDir == "" {
		return "", fmt.Errorf("dataDir is not initialized")
	}

	return a.mediaService().CaptureScreenInteractive()
}

// GetImageList returns image files from the shared image directory and Web Clip assets.
func (a *App) GetImageList() []ImageItem {
	items := a.mediaService().GetImageList()
	if items == nil {
		return nil
	}
	result := make([]ImageItem, len(items))
	for i, item := range items {
		result[i] = ImageItem(item)
	}
	return result
}

// GetCsvList returns a list of CSV files in the data/csv directory
func (a *App) GetCsvList() []CSVItem {
	items := a.mediaService().GetCsvList()
	if items == nil {
		return nil
	}
	result := make([]CSVItem, len(items))
	for i, item := range items {
		result[i] = CSVItem(item)
	}
	return result
}

// GetImageMetadata returns the YAML metadata associated with the provided image.
// If metadata file doesn't exist, it reads tags from WebP chunk and generates metadata.
func (a *App) GetImageMetadata(imagePath string) (string, error) {
	return a.mediaService().GetImageMetadata(imagePath)
}

// GetImageSystemMetadata returns privileged image metadata stored in the KMTD WebP chunk.
func (a *App) GetImageSystemMetadata(imagePath string) (string, error) {
	return a.mediaService().GetImageSystemMetadata(imagePath)
}

// SaveImageMetadata writes YAML metadata for the image, validating the format beforehand.
func (a *App) SaveImageMetadata(imagePath, yamlContent string) (bool, error) {
	return a.mediaService().SaveImageMetadata(imagePath, yamlContent)
}

// SaveImageSystemMetadata writes privileged metadata to the KMTD WebP chunk.
// Permission checks will be added here when the authorization model exists.
func (a *App) SaveImageSystemMetadata(imagePath, metadataContent string) (bool, error) {
	return a.mediaService().SaveImageSystemMetadata(imagePath, metadataContent)
}

// ImportImageFile copies an image file into karte_data/data/image.
func (a *App) ImportImageFile(src string) (string, error) {
	return a.mediaService().ImportImageFile(src)
}

// ImportImageBase64 saves image content provided as base64 (used when native paths are not available).
func (a *App) ImportImageBase64(filename, base64Data string) (string, error) {
	return a.mediaService().ImportImageBase64(filename, base64Data)
}

// ImportCsvFile copies a CSV file into karte_data/data/csv
func (a *App) ImportCsvFile(src string) (string, error) {
	return a.mediaService().ImportCsvFile(src)
}

// ImportCsvBase64 saves CSV content provided as base64 (used when native paths are not available).
func (a *App) ImportCsvBase64(filename, base64Data string) (string, error) {
	return a.mediaService().ImportCsvBase64(filename, base64Data)
}

// GetCsvFile reads a CSV file and returns its content as a 2D array
func (a *App) GetCsvFile(path string) ([][]string, error) {
	return a.mediaService().GetCsvFile(path)
}

// SaveCsvFile saves CSV content to a file
func (a *App) SaveCsvFile(path string, data [][]string) error {
	return a.mediaService().SaveCsvFile(path, data)
}

// GetAudioFileURL returns a URL for the audio file that can be used in HTML audio elements.
// The audioPath should be relative to dataDir (e.g., "data/audio/xxx.wav").
// Returns a URL path that will be served by the HTTP handler.
func (a *App) GetAudioFileURL(audioPath string) (string, error) {
	return a.mediaService().GetAudioFileURL(audioPath)
}

// GetImageFileURL returns a URL for the image file that can be used in HTML img elements.
// The imagePath should be relative to dataDir (e.g., "data/image/xxx.png").
func (a *App) GetImageFileURL(imagePath string) (string, error) {
	return a.mediaService().GetImageFileURL(imagePath)
}

// createAssetHandler adds media routes to the embedded asset handler.
func (a *App) createAssetHandler() http.Handler {
	// Get default asset handler
	defaultHandler := http.FileServer(http.FS(assets))

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/audio/"):
			a.mediaService().ServeFile(w, r, "/audio/", "audio")
		case strings.HasPrefix(r.URL.Path, "/image/"):
			a.mediaService().ServeFile(w, r, "/image/", "image")
		case strings.HasPrefix(r.URL.Path, "/pdf/"):
			a.mediaService().ServeFile(w, r, "/pdf/", "pdf")
		default:
			defaultHandler.ServeHTTP(w, r)
		}
	})
}

func (a *App) RenameImageFile(path, name string) (string, error) {
	return a.mediaService().RenameImageFile(path, name)
}

func (a *App) DeleteImageFile(path string) error {
	return a.mediaService().DeleteImageFile(path)
}

func (a *App) RenameCsvFile(path, name string) (string, error) {
	return a.mediaService().RenameCsvFile(path, name)
}

func (a *App) DeleteCsvFile(path string) error {
	return a.mediaService().DeleteCsvFile(path)
}

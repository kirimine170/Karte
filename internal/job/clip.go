package job

import (
	"encoding/json"
	"fmt"
	"image"
	_ "image/gif"
	_ "image/jpeg"
	_ "image/png"
	"os"
	"path/filepath"
	"strings"
	"time"

	"karte/internal/clip"
	"karte/internal/webpchunk"
	"karte/internal/webputil"
)

type Service struct {
	DataDir   string
	BuildSite func() error
	EmitEvent func(string, interface{})
	LogError  func(string)
}

func (s Service) emitEvent(name string, data interface{}) {
	if s.EmitEvent != nil {
		s.EmitEvent(name, data)
	}
}

func (s Service) logError(message string) {
	if s.LogError != nil {
		s.LogError(message)
	}
}

type ClipJob struct {
	MarkdownPath string
	AssetDir     string
}

type webClipImageMetadata struct {
	Schema     string                    `json:"schema"`
	Source     webClipMetadataSource     `json:"source"`
	Capture    webClipMetadataCapture    `json:"capture"`
	Relations  webClipMetadataRelations  `json:"relations"`
	Processing webClipMetadataProcessing `json:"processing"`
}

type webClipMetadataSource struct {
	Kind             string `json:"kind"`
	PageURL          string `json:"page_url"`
	ImageURL         string `json:"image_url"`
	ResolvedImageURL string `json:"resolved_image_url"`
	SiteName         string `json:"site_name"`
	PageTitle        string `json:"page_title"`
	HTMLAlt          string `json:"html_alt"`
	HTMLCaption      string `json:"html_caption"`
}

type webClipMetadataCapture struct {
	CapturedAt   string `json:"captured_at"`
	Method       string `json:"method"`
	HTTPStatus   int    `json:"http_status"`
	ContentType  string `json:"content_type"`
	ETag         string `json:"etag"`
	LastModified string `json:"last_modified"`
}

type webClipMetadataRelations struct {
	DocumentPath      string `json:"document_path"`
	MarkdownReference string `json:"markdown_reference"`
}

type webClipMetadataProcessing struct {
	OriginalFormat string `json:"original_format"`
	ConvertedTo    string `json:"converted_to"`
}

type imagePathReplacement struct {
	OriginalRel string
	WebPRel     string
}

func (s Service) Process(job ClipJob, interImageDelay time.Duration) error {
	if s.DataDir == "" {
		return fmt.Errorf("app dataDir is not initialized")
	}
	if !isWebClipMarkdownPath(job.MarkdownPath) || !isWebClipAssetDir(job.AssetDir) {
		return fmt.Errorf("invalid web clip conversion job: markdown=%s assetDir=%s", job.MarkdownPath, job.AssetDir)
	}

	markdownAbs := filepath.Join(s.DataDir, filepath.FromSlash(job.MarkdownPath))
	assetAbs := filepath.Join(s.DataDir, filepath.FromSlash(job.AssetDir))
	if _, err := os.Stat(markdownAbs); err != nil {
		return fmt.Errorf("stat clip markdown: %w", err)
	}
	if _, err := os.Stat(assetAbs); err != nil {
		return fmt.Errorf("stat clip asset dir: %w", err)
	}

	replacements := []imagePathReplacement{}
	imageManifest := s.loadWebClipImageManifest(assetAbs)
	err := filepath.Walk(assetAbs, func(p string, info os.FileInfo, err error) error {
		if err != nil {
			s.logError(fmt.Sprintf("Error walking web clip conversion path %s: %v", p, err))
			return nil
		}
		if info.IsDir() {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(info.Name()))
		if ext == ".webp" {
			webpRel, relErr := filepath.Rel(s.DataDir, p)
			if relErr == nil {
				webpRel = filepath.ToSlash(webpRel)
				item := imageManifest[webClipImageManifestKey(webpRel)]
				if err := s.writeWebClipMetadataToWebP(p, webpRel, webpRel, markdownAbs, item, ext); err != nil {
					s.logError(fmt.Sprintf("Failed to write Web Clip metadata to WebP: %s: %v", p, err))
				}
			}
			return nil
		}
		if !isConvertibleWebClipImageExt(ext) {
			return nil
		}
		webpAbs := strings.TrimSuffix(p, ext) + ".webp"
		if _, err := os.Stat(webpAbs); err == nil {
			originalRel, relErr := filepath.Rel(s.DataDir, p)
			if relErr == nil {
				webpRel, webpRelErr := filepath.Rel(s.DataDir, webpAbs)
				if webpRelErr == nil {
					originalRel = filepath.ToSlash(originalRel)
					webpRel = filepath.ToSlash(webpRel)
					item := imageManifest[webClipImageManifestKey(originalRel)]
					if err := s.writeWebClipMetadataToWebP(webpAbs, originalRel, webpRel, markdownAbs, item, ext); err != nil {
						s.logError(fmt.Sprintf("Failed to write Web Clip metadata to existing WebP: %s: %v", webpAbs, err))
					}
				}
			}
			return nil
		}
		if err := ConvertImageFileToWebP(p, webpAbs, ext); err != nil {
			s.logError(fmt.Sprintf("Failed to convert Web Clip image to WebP: %s -> %s: %v", p, webpAbs, err))
			return nil
		}

		originalRel, err := filepath.Rel(s.DataDir, p)
		if err != nil {
			return nil
		}
		webpRel, err := filepath.Rel(s.DataDir, webpAbs)
		if err != nil {
			return nil
		}
		replacements = append(replacements, imagePathReplacement{
			OriginalRel: filepath.ToSlash(originalRel),
			WebPRel:     filepath.ToSlash(webpRel),
		})
		item := imageManifest[webClipImageManifestKey(filepath.ToSlash(originalRel))]
		if err := s.writeWebClipMetadataToWebP(webpAbs, filepath.ToSlash(originalRel), filepath.ToSlash(webpRel), markdownAbs, item, ext); err != nil {
			s.logError(fmt.Sprintf("Failed to write Web Clip metadata to WebP: %s: %v", webpAbs, err))
		}
		s.emitEvent("image-imported", map[string]interface{}{
			"path":          filepath.ToSlash(webpRel),
			"webp_path":     filepath.ToSlash(webpRel),
			"original_path": filepath.ToSlash(originalRel),
			"source":        "web_clip",
		})
		if interImageDelay > 0 {
			time.Sleep(interImageDelay)
		}
		return nil
	})
	if err != nil {
		return fmt.Errorf("walk web clip assets: %w", err)
	}
	if len(replacements) == 0 {
		return nil
	}

	if updated, err := s.updateWebClipMarkdownImageRefs(markdownAbs, replacements); err != nil {
		return err
	} else if updated {
		s.emitEvent("file-changed", job.MarkdownPath)
		if s.BuildSite != nil {
			if err := s.BuildSite(); err != nil {
				s.logError(fmt.Sprintf("Failed to build site after Web Clip image conversion: %v", err))
			}
		}
	}
	return nil
}

func ConvertImageFileToWebP(sourceAbs, webpAbs, sourceExt string) error {
	sourceFile, err := os.Open(sourceAbs)
	if err != nil {
		return fmt.Errorf("open source image: %w", err)
	}
	defer sourceFile.Close()

	img, _, err := image.Decode(sourceFile)
	if err != nil {
		return fmt.Errorf("decode source image: %w", err)
	}

	tmpAbs := webpAbs + ".tmp"
	webpFile, err := os.OpenFile(tmpAbs, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return fmt.Errorf("create webp temp file: %w", err)
	}
	lossless := sourceExt == ".png" || sourceExt == ".gif"
	encodeErr := webputil.EncodeWebP(webpFile, img, lossless)
	closeErr := webpFile.Close()
	if encodeErr != nil {
		_ = os.Remove(tmpAbs)
		return fmt.Errorf("encode webp: %w", encodeErr)
	}
	if closeErr != nil {
		_ = os.Remove(tmpAbs)
		return fmt.Errorf("close webp temp file: %w", closeErr)
	}
	if err := os.Rename(tmpAbs, webpAbs); err != nil {
		_ = os.Remove(tmpAbs)
		return fmt.Errorf("replace webp file: %w", err)
	}
	return nil
}

func (s Service) loadWebClipImageManifest(assetAbs string) map[string]clip.ImageManifestItem {
	result := map[string]clip.ImageManifestItem{}
	data, err := os.ReadFile(filepath.Join(assetAbs, clip.ImageManifestFile))
	if err != nil {
		if !os.IsNotExist(err) {
			s.logError(fmt.Sprintf("Failed to read Web Clip image manifest: %v", err))
		}
		return result
	}
	var manifest clip.ImageManifest
	if err := json.Unmarshal(data, &manifest); err != nil {
		s.logError(fmt.Sprintf("Failed to parse Web Clip image manifest: %v", err))
		return result
	}
	for _, item := range manifest.Images {
		if item.LocalPath == "" {
			continue
		}
		key := webClipImageManifestKey(item.LocalPath)
		result[key] = item
	}
	return result
}

func webClipImageManifestKey(relPath string) string {
	relPath = filepath.ToSlash(filepath.Clean(relPath))
	return strings.TrimSuffix(relPath, strings.ToLower(filepath.Ext(relPath)))
}

func (s Service) writeWebClipMetadataToWebP(webpAbs, originalRel, webpRel, markdownAbs string, item clip.ImageManifestItem, sourceExt string) error {
	markdownReference, ok := s.webClipMarkdownReference(markdownAbs, webpRel)
	if !ok {
		markdownReference = filepath.ToSlash(webpRel)
	}
	documentPath := filepath.ToSlash(markdownAbs)
	if rel, err := filepath.Rel(s.DataDir, markdownAbs); err == nil {
		documentPath = filepath.ToSlash(rel)
	}
	originalFormat := item.OriginalFormat
	if originalFormat == "" {
		originalFormat = imageContentTypeFromExt(sourceExt)
	}
	if originalFormat == "" {
		originalFormat = "application/octet-stream"
	}
	metadata := webClipImageMetadata{
		Schema: "karte.image.metadata.v1",
		Source: webClipMetadataSource{
			Kind:             "web_clip",
			PageURL:          item.PageURL,
			ImageURL:         item.ImageURL,
			ResolvedImageURL: item.ResolvedImageURL,
			SiteName:         item.SiteName,
			PageTitle:        item.PageTitle,
			HTMLAlt:          item.HTMLAlt,
			HTMLCaption:      item.HTMLCaption,
		},
		Capture: webClipMetadataCapture{
			CapturedAt:   item.CapturedAt,
			Method:       "url_clip",
			HTTPStatus:   item.HTTPStatus,
			ContentType:  item.ContentType,
			ETag:         item.ETag,
			LastModified: item.LastModified,
		},
		Relations: webClipMetadataRelations{
			DocumentPath:      documentPath,
			MarkdownReference: markdownReference,
		},
		Processing: webClipMetadataProcessing{
			OriginalFormat: originalFormat,
			ConvertedTo:    "image/webp",
		},
	}
	if metadata.Capture.ContentType == "" {
		metadata.Capture.ContentType = originalFormat
	}
	if metadata.Source.ResolvedImageURL == "" {
		metadata.Source.ResolvedImageURL = item.ImageURL
	}
	data, err := json.MarshalIndent(metadata, "", "  ")
	if err != nil {
		return fmt.Errorf("marshal Web Clip image metadata: %w", err)
	}
	return webpchunk.WriteMetadataToWebP(webpAbs, data)
}

func (s Service) webClipMarkdownReference(markdownAbs, imageRel string) (string, bool) {
	imageAbs := filepath.Join(s.DataDir, filepath.FromSlash(imageRel))
	ref, err := filepath.Rel(filepath.Dir(markdownAbs), imageAbs)
	if err != nil {
		return "", false
	}
	return filepath.ToSlash(ref), true
}

func imageContentTypeFromExt(ext string) string {
	switch strings.ToLower(ext) {
	case ".jpg", ".jpeg":
		return "image/jpeg"
	case ".png":
		return "image/png"
	case ".gif":
		return "image/gif"
	case ".webp":
		return "image/webp"
	default:
		return ""
	}
}

func (s Service) MetadataFromManifest(relImagePath string) map[string]interface{} {
	if !strings.HasPrefix(filepath.ToSlash(relImagePath), "content/clips/assets/") {
		return nil
	}
	assetDir := filepath.Dir(filepath.Join(s.DataDir, filepath.FromSlash(relImagePath)))
	manifest := s.loadWebClipImageManifest(assetDir)
	item, ok := manifest[webClipImageManifestKey(relImagePath)]
	if !ok {
		return nil
	}
	originalFormat := item.OriginalFormat
	if originalFormat == "" {
		originalFormat = imageContentTypeFromExt(filepath.Ext(relImagePath))
	}
	metadata := webClipImageMetadata{
		Schema: "karte.image.metadata.v1",
		Source: webClipMetadataSource{
			Kind:             "web_clip",
			PageURL:          item.PageURL,
			ImageURL:         item.ImageURL,
			ResolvedImageURL: item.ResolvedImageURL,
			SiteName:         item.SiteName,
			PageTitle:        item.PageTitle,
			HTMLAlt:          item.HTMLAlt,
			HTMLCaption:      item.HTMLCaption,
		},
		Capture: webClipMetadataCapture{
			CapturedAt:   item.CapturedAt,
			Method:       "url_clip",
			HTTPStatus:   item.HTTPStatus,
			ContentType:  item.ContentType,
			ETag:         item.ETag,
			LastModified: item.LastModified,
		},
		Relations: webClipMetadataRelations{
			DocumentPath:      webClipDocumentPathFromAsset(relImagePath),
			MarkdownReference: item.MarkdownReference,
		},
		Processing: webClipMetadataProcessing{
			OriginalFormat: originalFormat,
			ConvertedTo:    "",
		},
	}
	if strings.ToLower(filepath.Ext(relImagePath)) == ".webp" {
		metadata.Processing.ConvertedTo = "image/webp"
		metadata.Relations.MarkdownReference = strings.TrimSuffix(item.MarkdownReference, filepath.Ext(item.MarkdownReference)) + ".webp"
	}
	var asMap map[string]interface{}
	data, err := json.Marshal(metadata)
	if err != nil {
		return nil
	}
	if err := json.Unmarshal(data, &asMap); err != nil {
		return nil
	}
	return asMap
}

func webClipDocumentPathFromAsset(relImagePath string) string {
	relImagePath = filepath.ToSlash(filepath.Clean(relImagePath))
	const prefix = "content/clips/assets/"
	if !strings.HasPrefix(relImagePath, prefix) {
		return ""
	}
	rest := strings.TrimPrefix(relImagePath, prefix)
	parts := strings.Split(rest, "/")
	if len(parts) == 0 || parts[0] == "" {
		return ""
	}
	return "content/clips/" + parts[0] + ".md"
}

func (s Service) updateWebClipMarkdownImageRefs(markdownAbs string, replacements []imagePathReplacement) (bool, error) {
	contentBytes, err := os.ReadFile(markdownAbs)
	if err != nil {
		return false, fmt.Errorf("read clip markdown: %w", err)
	}
	content := string(contentBytes)
	updated := content
	markdownDir := filepath.Dir(markdownAbs)
	for _, replacement := range replacements {
		originalAbs := filepath.Join(s.DataDir, filepath.FromSlash(replacement.OriginalRel))
		webpAbs := filepath.Join(s.DataDir, filepath.FromSlash(replacement.WebPRel))
		originalMarkdownRel, err := filepath.Rel(markdownDir, originalAbs)
		if err != nil {
			continue
		}
		webpMarkdownRel, err := filepath.Rel(markdownDir, webpAbs)
		if err != nil {
			continue
		}
		originalMarkdownRel = filepath.ToSlash(originalMarkdownRel)
		webpMarkdownRel = filepath.ToSlash(webpMarkdownRel)
		updated = strings.ReplaceAll(updated, originalMarkdownRel, webpMarkdownRel)
		updated = strings.ReplaceAll(updated, "./"+originalMarkdownRel, "./"+webpMarkdownRel)
	}
	if updated == content {
		return false, nil
	}
	if err := os.WriteFile(markdownAbs, []byte(updated), 0o644); err != nil {
		return false, fmt.Errorf("write clip markdown: %w", err)
	}
	return true, nil
}

func isWebClipMarkdownPath(path string) bool {
	path = filepath.ToSlash(filepath.Clean(path))
	return strings.HasPrefix(path, "content/clips/") && strings.HasSuffix(strings.ToLower(path), ".md")
}

func isWebClipAssetDir(path string) bool {
	path = filepath.ToSlash(filepath.Clean(path))
	return strings.HasPrefix(path, "content/clips/assets/")
}

func isConvertibleWebClipImageExt(ext string) bool {
	switch strings.ToLower(ext) {
	case ".jpg", ".jpeg", ".png", ".gif":
		return true
	default:
		return false
	}
}

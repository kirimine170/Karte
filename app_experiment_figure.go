package main

import (
	"encoding/base64"
	"errors"
	"fmt"
	"html"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"strings"

	karterenderer "github.com/kirimine170/KarteRenderer"

	"karte/internal/canonical"
	"karte/internal/ephyoutbox"
	"karte/internal/runtimepath"
)

const experimentFiguresKey = "experiment_figures"

// Record provenance in the document as well as in the archived proposal.
func setExperimentProvenance(frontmatter map[string]any, proposal ephyoutbox.Proposal, docID string) {
	var sources []map[string]string
	for _, ref := range proposal.SourceRefs {
		if asset := ref.FigurePath(docID); asset != "" {
			sources = append(sources, map[string]string{
				"asset": asset, "logical_ref": ref.Reference, "sha256": ref.SHA256, "media_type": ref.MediaType,
			})
		}
	}
	if len(sources) != 0 {
		frontmatter[experimentFiguresKey] = sources
	}
}

func (a *App) saveExperimentFigures(proposal ephyoutbox.Proposal, docPath, docID string) ([]string, error) {
	for _, ref := range proposal.SourceRefs {
		if ref.MediaType != "" {
			return a.installExperimentFigures(proposal, docPath, docID)
		}
	}
	return nil, nil
}

func (a *App) installExperimentFigures(proposal ephyoutbox.Proposal, docPath, docID string) ([]string, error) {
	evidence, err := ephyoutbox.NewExperimentEvidenceStore(a.dataDir)
	if err != nil {
		return nil, err
	}
	defer evidence.Close()
	images, err := evidence.ReadFigureEvidence(proposal)
	if err != nil {
		return nil, fmt.Errorf("verify experiment figures: %w", err)
	}
	var paths []string
	err = canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error {
		for _, ref := range proposal.SourceRefs {
			raw, ok := images[ref.Reference]
			if !ok {
				continue
			}
			dest := path.Join(path.Dir(docPath), ref.FigurePath(docID))
			paths = append(paths, dest)
			previous, err := w.CurrentHash(dest)
			if err != nil {
				return err
			}
			if previous != nil {
				if *previous != ref.SHA256 {
					return fmt.Errorf("existing experiment figure differs: %s", ref.Reference)
				}
				continue
			}
			if err := w.WriteCAS(dest, nil, raw, 0600); err != nil {
				return fmt.Errorf("save figure %s: %w", ref.Reference, err)
			}
		}
		return nil
	})
	return paths, err
}

const experimentAssetPattern = `assets/[a-f0-9]{64}/[a-f0-9]{64}\.(?:png|jpeg|webp)`

var experimentFileImage = regexp.MustCompile(`(<img src=")(file:[^"]*/(` + experimentAssetPattern + `))(")`)
var experimentImageTag = regexp.MustCompile(`(<img src=")/image/([^"]*/(` + experimentAssetPattern + `))(")`)
var experimentAssetPath = regexp.MustCompile(`^` + experimentAssetPattern + `$`)

// Copy the figures before moving the report so other documents using the old
// paths and interrupted moves can still read the original images.
func (a *App) moveExperimentReport(oldPath, newPath, oldAbs, newAbs string, content []byte, metadata any) ([]string, error) {
	figures, ok := metadata.([]any)
	if !ok || len(figures) == 0 {
		return nil, fmt.Errorf("invalid experiment figure metadata")
	}
	var assets []string
	err := canonical.WithWriter(a.dataDir, func(w *canonical.Writer) (err error) {
		current, err := w.Read(oldPath)
		if err != nil {
			return err
		}
		if canonical.Hash(current) != canonical.Hash(content) {
			return canonical.ErrConflict
		}
		if _, err := os.Lstat(newAbs); !errors.Is(err, os.ErrNotExist) {
			if err != nil {
				return err
			}
			return fmt.Errorf("target file already exists: %s", newPath)
		}

		var created []string
		defer func() {
			if err != nil {
				for _, dest := range created {
					err = errors.Join(err, w.Remove(dest))
				}
			}
		}()
		for _, figure := range figures {
			fields, _ := figure.(map[string]any)
			asset, _ := fields["asset"].(string)
			sha, _ := fields["sha256"].(string)
			if !experimentAssetPath.MatchString(asset) || strings.TrimSuffix(path.Base(asset), path.Ext(asset)) != sha {
				return fmt.Errorf("invalid experiment figure asset: %q", asset)
			}
			source := path.Join(path.Dir(oldPath), asset)
			raw, err := w.ReadLimit(source, ephyoutbox.MaxExperimentFigureBytes)
			if err != nil {
				return fmt.Errorf("read experiment figure %s: %w", source, err)
			}
			if canonical.Hash(raw) != sha {
				return fmt.Errorf("experiment figure SHA-256 does not match: %s", source)
			}
			dest := path.Join(path.Dir(newPath), asset)
			existing, err := w.ReadLimit(dest, ephyoutbox.MaxExperimentFigureBytes)
			switch {
			case errors.Is(err, os.ErrNotExist):
				if err := w.WriteCAS(dest, nil, raw, 0600); err != nil {
					return fmt.Errorf("copy experiment figure %s: %w", dest, err)
				}
				created = append(created, dest)
			case err != nil:
				return fmt.Errorf("read destination figure %s: %w", dest, err)
			case canonical.Hash(existing) != sha:
				return fmt.Errorf("destination experiment figure differs: %s", dest)
			}
			assets = append(assets, dest)
		}
		return os.Rename(oldAbs, newAbs)
	})
	return assets, err
}

type reportPreviewFS struct {
	karterenderer.OSFileSystem
	docPath string
	content []byte
}

func (fs reportPreviewFS) ReadFile(name string) ([]byte, error) {
	if name == fs.docPath {
		return fs.content, nil
	}
	return fs.OSFileSystem.ReadFile(name)
}

// Render editor content at the canonical document's location so the same
// relative paths work in preview, file rendering, and a copied report folder.
func (a *App) renderExperimentPreview(docPath, content string) (string, error) {
	abs, ok := a.resolveContentPath(docPath)
	if !ok {
		return "", fmt.Errorf("invalid experiment report path")
	}
	renderer := karterenderer.NewRenderer(reportPreviewFS{docPath: abs, content: []byte(content)})
	output, _, err := renderer.RenderMarkdownWithOptions(a.dataDir, abs, false)
	if err != nil {
		return "", err
	}
	return experimentFileImage.ReplaceAllStringFunc(output, func(match string) string {
		parts := experimentFileImage.FindStringSubmatch(match)
		relative := path.Join(path.Dir(docPath), parts[3])
		local, err := runtimepath.FileURL(filepath.Join(filepath.Dir(abs), filepath.FromSlash(parts[3])))
		if err != nil || html.EscapeString(local) != parts[2] {
			return match
		}
		if media, ok := a.resolvePreviewImageURL(relative, docPath); ok {
			return parts[1] + html.EscapeString(media) + parts[4]
		}
		return match
	}), nil
}

// A standalone export must be readable without the app's image handler.
func (a *App) embedExperimentFigures(docPath, output string) (string, error) {
	if !experimentImageTag.MatchString(output) {
		return output, nil
	}
	embedded := output
	err := canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error {
		var readErr error
		embedded = experimentImageTag.ReplaceAllStringFunc(output, func(match string) string {
			parts := experimentImageTag.FindStringSubmatch(match)
			relative := path.Join(path.Dir(docPath), parts[3])
			if decoded, err := url.PathUnescape(html.UnescapeString(parts[2])); err != nil || decoded != relative {
				return match
			}
			raw, err := w.ReadLimit(relative, ephyoutbox.MaxExperimentFigureBytes)
			if err != nil {
				readErr = fmt.Errorf("read experiment figure for export: %w", err)
				return match
			}
			sha, format, _ := strings.Cut(path.Base(relative), ".")
			if ephyoutbox.SHA256Bytes(raw) != sha {
				readErr = fmt.Errorf("experiment figure SHA-256 does not match: %s", relative)
				return match
			}
			return parts[1] + "data:image/" + format + ";base64," + base64.StdEncoding.EncodeToString(raw) + parts[4]
		})
		return readErr
	})
	return embedded, err
}

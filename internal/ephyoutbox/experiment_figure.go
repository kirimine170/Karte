package ephyoutbox

import (
	"bytes"
	"fmt"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"path"
	"strings"
	"unicode"
	"unicode/utf8"

	_ "golang.org/x/image/webp"
)

// MaxExperimentFigureBytes bounds the size of one screenshot.
const MaxExperimentFigureBytes = 20 << 20

const (
	maxFigureTotal  = 64 << 20
	maxFigurePixels = 40_000_000
)

// ExperimentFigure opts a supplied evidence file into the report.
type ExperimentFigure struct {
	Caption string `json:"caption"`
	Source  string `json:"source"`
	Alt     string `json:"alt"`
	Capture string `json:"capture,omitempty"`
}

func (f ExperimentFigure) attributes() [4]struct{ name, value string } {
	return [4]struct{ name, value string }{
		{"caption", f.Caption},
		{"source", f.Source},
		{"alt", f.Alt},
		{"note", f.Capture},
	}
}

func (f ExperimentFigure) validate(ref string) error {
	for _, attr := range f.attributes() {
		if attr.name == "note" && attr.value == "" {
			continue
		}
		if strings.TrimSpace(attr.value) == "" || utf8.RuneCountInString(attr.value) > 1024 ||
			!utf8.ValidString(attr.value) || strings.ContainsFunc(attr.value, unicode.IsControl) ||
			strings.ContainsAny(attr.value, "\u2028\u2029") {
			return fmt.Errorf("figure %s: invalid %s text", ref, attr.name)
		}
	}
	return nil
}

// FigurePath returns the document-relative asset path for screenshot evidence.
func (ref SourceRef) FigurePath(docID string) string {
	switch ref.MediaType {
	case "image/png", "image/jpeg", "image/webp":
		return path.Join("assets", docID, ref.SHA256+"."+strings.TrimPrefix(ref.MediaType, "image/"))
	default:
		return ""
	}
}

func (proposal Proposal) validateFigureSources() error {
	for _, ref := range proposal.SourceRefs {
		if ref.MediaType == "" {
			continue
		}
		if proposal.Operation != "create" || proposal.Placement.Kind != "report" || !validEvidenceCandidate(proposal.CandidateID) ||
			ref.FigurePath("") == "" {
			return fmt.Errorf("invalid experiment figure source: %s", ref.Reference)
		}
		for _, source := range proposal.SourceRefs {
			if source.Type != "experiment-evidence" {
				return fmt.Errorf("experiment figures require experiment evidence sources")
			}
		}
		_, err := evidenceRefs(proposal.experimentEvidence())
		return err
	}
	return nil
}

func (proposal Proposal) experimentEvidence() []ExperimentEvidence {
	evidence := make([]ExperimentEvidence, 0, len(proposal.SourceRefs))
	for _, source := range proposal.SourceRefs {
		evidence = append(evidence, ExperimentEvidence{LogicalRef: source.Reference, SHA256: source.SHA256})
	}
	return evidence
}

func screenshotMedia(raw []byte) (string, error) {
	if len(raw) == 0 {
		return "", fmt.Errorf("screenshot is missing or empty")
	}
	if len(raw) > MaxExperimentFigureBytes {
		return "", fmt.Errorf("screenshot exceeds size limit")
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if err != nil || (format != "png" && format != "jpeg" && format != "webp") {
		return "", fmt.Errorf("expected a readable PNG, JPEG, or WebP screenshot")
	}
	if config.Width <= 0 || config.Height <= 0 || int64(config.Width)*int64(config.Height) > maxFigurePixels {
		return "", fmt.Errorf("screenshot exceeds pixel limit")
	}
	if _, _, err := image.Decode(bytes.NewReader(raw)); err != nil {
		return "", fmt.Errorf("decode screenshot: %w", err)
	}
	return "image/" + format, nil
}

func writeExperimentFigure(buf *strings.Builder, candidateID string, index int, evidence ExperimentEvidence, raw []byte, ref *SourceRef) error {
	media, err := screenshotMedia(raw)
	if err != nil {
		return fmt.Errorf("figure %s: %w", evidence.LogicalRef, err)
	}
	if SHA256Bytes(raw) != evidence.SHA256 {
		return fmt.Errorf("figure %s: supplied screenshot SHA-256 does not match", evidence.LogicalRef)
	}
	ref.MediaType = media
	docID, err := DeriveCreateDocID(candidateID)
	if err != nil {
		return err
	}
	id := fmt.Sprintf("evidence-%d", index+1)
	fmt.Fprintf(buf, "@figure(id=\"%s\" src=\"%s\"", id, ref.FigurePath(docID))
	for _, attr := range evidence.Figure.attributes() {
		if attr.value == "" {
			continue
		}
		value := strings.TrimSpace(attr.value)
		// The renderer accepts either quote delimiter and has no escape syntax.
		quote := "\""
		if strings.Contains(value, quote) {
			quote = "'"
			value = strings.ReplaceAll(value, "'", "’")
		}
		fmt.Fprintf(buf, " %s=%s%s%s", attr.name, quote, value, quote)
	}
	fmt.Fprintf(buf, ")\n\n@ref(%s)\n\n", id)
	return nil
}

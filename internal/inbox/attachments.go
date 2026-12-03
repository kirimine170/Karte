package inbox

import (
	"errors"
	"fmt"
	"os"
	"path"
	"path/filepath"
	"strings"
	"unicode/utf8"

	"karte/internal/canonical"
	"karte/internal/ephyoutbox"
)

const maxAttachmentBytes = 32 * 1024 * 1024

func importAttachments(w *canonical.Writer, itemDir string, proposal ephyoutbox.Proposal) ([]map[string]any, error) {
	out := make([]map[string]any, 0, len(proposal.SourceRefs))
	for _, ref := range proposal.SourceRefs {
		attachment := map[string]any{
			"source": map[string]string{"type": ref.Type, "reference": ref.Reference},
		}
		if ref.MediaType != "" {
			attachment["media_type"] = ref.MediaType
		}
		name := attachmentName(ref.Reference)
		if name != "" {
			attachment["name"] = name
		}
		local, ok := sourcePath(ref, proposal.CandidateID)
		if !ok {
			if ref.SHA256 != "" {
				attachment["sha256"] = ref.SHA256
			}
			out = append(out, attachment)
			continue
		}
		raw, err := w.ReadLimit(local, maxAttachmentBytes)
		if err != nil {
			if pathMissing(err) {
				if ref.SHA256 != "" {
					attachment["sha256"] = ref.SHA256
				}
				out = append(out, attachment)
				continue
			}
			return nil, err
		}
		digest := canonical.Hash(raw)
		if ref.SHA256 != "" && !strings.EqualFold(ref.SHA256, digest) {
			return nil, fmt.Errorf("添付のハッシュが一致しません")
		}
		if name == "" {
			name = "file"
			attachment["name"] = name
		}
		dest := itemDir + "/files/" + digest[:12] + "-" + name
		current, err := w.CurrentHash(dest)
		if err != nil {
			return nil, err
		}
		if current == nil {
			if err := w.WriteCAS(dest, nil, raw, 0600); err != nil {
				return nil, err
			}
		} else if *current != digest {
			return nil, canonical.ErrConflict
		}
		attachment["sha256"] = digest
		attachment["size"] = len(raw)
		attachment["path"] = dest
		out = append(out, attachment)
	}
	return out, nil
}

func sourcePath(ref ephyoutbox.SourceRef, candidateID string) (string, bool) {
	if ref.Type == "experiment-evidence" {
		rel, ok := workspacePath(ref.Reference)
		if !ok || !evidenceCandidate(candidateID) {
			return "", false
		}
		return ".mdsys/ephy/experiments/" + candidateID + "/" + rel, true
	}
	return workspacePath(ref.Reference)
}

func evidenceCandidate(id string) bool {
	id = strings.TrimSpace(id)
	return id != "" && !strings.Contains(id, "/") && filepath.IsLocal(filepath.FromSlash(id))
}

func workspacePath(reference string) (string, bool) {
	reference = strings.TrimSpace(reference)
	if reference == "" || strings.Contains(reference, "://") {
		return "", false
	}
	name := strings.TrimPrefix(filepath.ToSlash(reference), "./")
	if name == "" || strings.HasPrefix(name, "/") {
		return "", false
	}
	cleaned := filepath.ToSlash(filepath.Clean(name))
	if cleaned == "." || !filepath.IsLocal(filepath.FromSlash(cleaned)) {
		return "", false
	}
	return cleaned, true
}

func attachmentName(reference string) string {
	base := path.Base(strings.ReplaceAll(strings.TrimSpace(reference), "\\", "/"))
	var b strings.Builder
	for _, r := range base {
		if r < 32 || r == 127 || r == '/' || r == '\\' || r == ':' {
			continue
		}
		b.WriteRune(r)
	}
	name := strings.Trim(b.String(), " .")
	return limitAttachmentName(name)
}

// 12 hex digits plus a hyphen, leaving room on a 255-byte filename.
const maxAttachmentNameBytes = 255 - 13

func limitAttachmentName(name string) string {
	if name == "" || name == "." || name == ".." {
		return "file"
	}
	if len(name) > maxAttachmentNameBytes {
		n := maxAttachmentNameBytes
		for n > 0 && !utf8.ValidString(name[:n]) {
			n--
		}
		name = strings.Trim(name[:n], " .")
	}
	if name == "" || name == "." || name == ".." {
		return "file"
	}
	return name
}

func pathMissing(err error) bool {
	return errors.Is(err, os.ErrNotExist)
}

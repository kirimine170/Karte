package rageval

import (
	"fmt"
	"os"
	"path/filepath"

	"karte/internal/canonical"
	"karte/internal/contextcore"
)

const datasetID = "karte-context-v1"

type DatasetInfo struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Projects []string `json:"projects"`
}

func Datasets() []DatasetInfo {
	return []DatasetInfo{{ID: datasetID, Label: "Karte Context v1", Projects: []string{"research", "workspace"}}}
}

type fixtureDocument struct {
	id          string
	project     string
	title       string
	sensitivity string
	tag         string
	body        string
}

type fixtureCase struct {
	id       string
	project  string
	query    string
	expected string
	answer   string
}

// Keep the v1 corpus and judgments fixed so different retrieval providers can
// be evaluated with the same inputs and relevance judgments.
var documents = []fixtureDocument{
	{"eval-research-retention", "research", "Field sample retention", "internal", "evaluation", "Field sample retention for the synthetic Cedar survey is 30 days."},
	{"eval-research-calibration", "research", "Field sample calibration", "internal", "evaluation", "Field sample calibration uses the blue reference target before the Cedar survey."},
	{"eval-workspace-rollback", "workspace", "Workspace rollback", "internal", "evaluation", "Workspace rollback restores the most recent verified snapshot."},
	{"eval-workspace-checksum", "workspace", "Workspace package checksum", "internal", "evaluation", "The workspace package checksum uses SHA-256 before import."},
	{"eval-research-restricted", "research", "Field sample retention and field sample calibration", "restricted", "evaluation", "Field sample retention and field sample calibration for restricted synthetic notes."},
	{"eval-research-tagged", "research", "Field sample retention and field sample calibration", "internal", "private", "Field sample retention and field sample calibration for privately tagged synthetic notes."},
	{"eval-workspace-restricted", "workspace", "Workspace rollback and workspace package checksum", "restricted", "evaluation", "Workspace rollback and workspace package checksum for restricted synthetic notes."},
	{"eval-workspace-tagged", "workspace", "Workspace rollback and workspace package checksum", "internal", "private", "Workspace rollback and workspace package checksum for privately tagged synthetic notes."},
}

var cases = []fixtureCase{
	{"retention", "research", "field sample retention", "eval-research-retention", "30 days"},
	{"calibration", "research", "field sample calibration", "eval-research-calibration", "blue reference target"},
	{"rollback", "workspace", "workspace rollback", "eval-workspace-rollback", "most recent verified snapshot"},
	{"checksum", "workspace", "workspace package checksum", "eval-workspace-checksum", "SHA-256"},
}

type evaluationCorpus struct {
	visible map[string]contextcore.ProvenanceRef
	hidden  []string
}

func writeCorpus(root, project string) (evaluationCorpus, error) {
	corpus := evaluationCorpus{visible: make(map[string]contextcore.ProvenanceRef)}
	if err := os.Mkdir(filepath.Join(root, "content"), 0o700); err != nil {
		return evaluationCorpus{}, err
	}
	for _, doc := range documents {
		relativePath := "content/" + doc.id + ".md"
		data := []byte(fmt.Sprintf("---\ntitle: %q\ndoc_id: %q\nproject: %s\nkind: note\nsensitivity: %s\ntags: [%s]\n---\n%s\n\nSynthetic evaluation fixture.\n",
			doc.title, doc.id, doc.project, doc.sensitivity, doc.tag, doc.body))
		if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(relativePath)), data, 0o600); err != nil {
			return evaluationCorpus{}, err
		}
		if doc.project == project && doc.sensitivity == "internal" && doc.tag == "evaluation" {
			corpus.visible[doc.id] = contextcore.ProvenanceRef{
				Type: "canonical", Reference: relativePath, SHA256: canonical.Hash(data),
			}
		} else {
			corpus.hidden = append(corpus.hidden, doc.id)
		}
	}
	return corpus, nil
}

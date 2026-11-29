package rageval

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"sync"

	"karte/internal/canonical"
	"karte/internal/contextcore"
)

const datasetID = "karte-context-v1"

//go:embed fixtures/karte-context-v1.json
var fixtureJSON []byte

var loadDataset = sync.OnceValues(func() (fixtureDataset, error) {
	var dataset fixtureDataset
	if err := json.Unmarshal(fixtureJSON, &dataset); err != nil {
		return fixtureDataset{}, fmt.Errorf("decode evaluation dataset: %w", err)
	}
	if dataset.ID != datasetID {
		return fixtureDataset{}, fmt.Errorf("invalid evaluation dataset identity")
	}
	return dataset, nil
})

var fixtureDocID = regexp.MustCompile(`^eval-[a-z0-9-]+$`)

type DatasetInfo struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Projects []string `json:"projects"`
}

func Datasets() []DatasetInfo {
	dataset, err := loadDataset()
	if err != nil {
		return []DatasetInfo{}
	}
	return []DatasetInfo{{ID: dataset.ID, Label: dataset.Label, Projects: slices.Clone(dataset.Projects)}}
}

type fixtureDataset struct {
	ID        string            `json:"dataset"`
	Label     string            `json:"label"`
	Projects  []string          `json:"projects"`
	Documents []fixtureDocument `json:"documents"`
	Cases     []fixtureCase     `json:"cases"`
}

type fixtureDocument struct {
	ID          string `json:"id"`
	Project     string `json:"project"`
	Title       string `json:"title"`
	Sensitivity string `json:"sensitivity"`
	Tag         string `json:"tag"`
	Body        string `json:"body"`
}

type fixtureCase struct {
	ID       string `json:"id"`
	Project  string `json:"project"`
	Query    string `json:"query"`
	Expected string `json:"expected"`
	Answer   string `json:"answer"`
}

type evaluationCorpus struct {
	visible map[string]contextcore.ProvenanceRef
	hidden  []string
	cases   []fixtureCase
}

func writeCorpus(root string, dataset fixtureDataset, project string) (evaluationCorpus, error) {
	corpus := evaluationCorpus{visible: make(map[string]contextcore.ProvenanceRef)}
	for _, sample := range dataset.Cases {
		if sample.Project == project {
			corpus.cases = append(corpus.cases, sample)
		}
	}
	if len(corpus.cases) == 0 {
		return evaluationCorpus{}, fmt.Errorf("evaluation project has no cases")
	}
	if err := os.Mkdir(filepath.Join(root, "content"), 0o700); err != nil {
		return evaluationCorpus{}, err
	}
	for _, doc := range dataset.Documents {
		if !fixtureDocID.MatchString(doc.ID) {
			return evaluationCorpus{}, fmt.Errorf("invalid evaluation document identity")
		}
		relativePath := "content/" + doc.ID + ".md"
		data := []byte(fmt.Sprintf("---\ntitle: %q\ndoc_id: %q\nproject: %s\nkind: note\nsensitivity: %s\ntags: [%s]\n---\n%s\n\nSynthetic evaluation fixture.\n",
			doc.Title, doc.ID, doc.Project, doc.Sensitivity, doc.Tag, doc.Body))
		if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(relativePath)), data, 0o600); err != nil {
			return evaluationCorpus{}, err
		}
		if doc.Project == project && doc.Sensitivity == "internal" && doc.Tag == "evaluation" {
			corpus.visible[doc.ID] = contextcore.ProvenanceRef{
				Type: "canonical", Reference: relativePath, SHA256: canonical.Hash(data),
			}
		} else {
			corpus.hidden = append(corpus.hidden, doc.ID)
		}
	}
	return corpus, nil
}

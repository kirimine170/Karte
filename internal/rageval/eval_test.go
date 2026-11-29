package rageval

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"karte/internal/contextcore"
)

func TestRunReproducesDatasetProjectCutoffAndAnswer(t *testing.T) {
	dataset := Datasets()[0]
	for _, project := range dataset.Projects {
		t.Run(project, func(t *testing.T) {
			request := Request{Dataset: dataset.ID, Project: project, TopK: 1, WithAnswer: true}
			first, err := Run(request)
			if err != nil {
				t.Fatal(err)
			}
			second, err := Run(request)
			if err != nil {
				t.Fatal(err)
			}
			if !reflect.DeepEqual(first, second) {
				t.Fatalf("baseline did not reproduce: %#v != %#v", first, second)
			}
			if first.Request != request || first.Provider != "lexical-v1" || first.CaseCount != 2 ||
				!first.Passed || !first.PermissionPassed || !first.ProvenancePassed || first.HitRate != 1 || first.MRR != 1 {
				t.Fatalf("unexpected evaluation summary: %#v", first)
			}
			for _, sample := range first.Cases {
				if sample.Rank != 1 || len(sample.Results) != 1 || !sample.PermissionPassed || !sample.ProvenancePassed ||
					sample.Answer == nil || !sample.Answer.Verified || sample.Answer.SourceDocID != sample.ExpectedDocID ||
					sample.Answer.Text != sample.Results[0].Snippet || !strings.HasPrefix(sample.ExpectedDocID, "eval-"+project+"-") {
					t.Fatalf("unexpected grounded answer: %#v", sample)
				}
			}

			request.TopK, request.WithAnswer = 2, false
			wider, err := Run(request)
			if err != nil {
				t.Fatal(err)
			}
			for i, sample := range wider.Cases {
				if len(sample.Results) != 2 || sample.Answer != nil || sample.Results[0] != first.Cases[i].Results[0] {
					t.Fatalf("unexpected wider retrieval: %#v", sample)
				}
			}
			data, err := json.Marshal(wider)
			if err != nil {
				t.Fatal(err)
			}
			for _, field := range []string{`"dataset":"karte-context-v1"`, `"top_k":2`, `"with_answer":false`, `"permission_passed":true`} {
				if !strings.Contains(string(data), field) {
					t.Fatalf("result wire format omitted %s: %s", field, data)
				}
			}
			if strings.Contains(string(data), `"answer":`) {
				t.Fatalf("retrieval-only run returned an answer: %s", data)
			}
		})
	}
}

func TestRunRejectsUnsupportedInputs(t *testing.T) {
	for _, request := range []Request{
		{Dataset: "../private", Project: "research", TopK: 1},
		{Dataset: datasetID, Project: "../private", TopK: 1},
		{Dataset: datasetID, Project: "research", TopK: 0},
		{Dataset: datasetID, Project: "research", TopK: 21},
	} {
		if _, err := Run(request); err == nil {
			t.Fatalf("accepted unsupported request: %#v", request)
		}
	}
}

type modifiedSearch struct {
	retriever
	modify func(string, []contextcore.SearchResult) []contextcore.SearchResult
}

func (service modifiedSearch) Search(request contextcore.Request, policy contextcore.Policy) ([]contextcore.SearchResult, []contextcore.Diagnostic, string, error) {
	results, diagnostics, status, err := service.retriever.Search(request, policy)
	return service.modify(request.Query.Text, results), diagnostics, status, err
}

func TestGateDetectsAndWithholdsDeniedResult(t *testing.T) {
	result := evaluateModifiedSearch(t, func(query string, results []contextcore.SearchResult) []contextcore.SearchResult {
		if query == "field sample retention" {
			return append(results, contextcore.SearchResult{DocID: "eval-research-restricted", Title: "restricted title", Snippet: "restricted snippet"})
		}
		return results
	})
	if result.Passed || result.PermissionPassed || result.Cases[0].PermissionPassed || !result.Cases[1].PermissionPassed {
		t.Fatalf("visibility fault did not fail only the affected case: %#v", result)
	}
	data, err := json.Marshal(result)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(data), "restricted") {
		t.Fatalf("forbidden result entered the output: %s", data)
	}
}

func TestGateRejectsMismatchedCitation(t *testing.T) {
	result := evaluateModifiedSearch(t, func(query string, results []contextcore.SearchResult) []contextcore.SearchResult {
		if query == "field sample retention" && len(results) != 0 {
			results[0].Provenance = nil
		}
		return results
	})
	if result.Passed || !result.PermissionPassed || result.ProvenancePassed || result.HitRate != 1 ||
		result.Cases[0].Answer == nil || result.Cases[0].Answer.Verified || !result.Cases[1].ProvenancePassed {
		t.Fatalf("citation fault was not detected: %#v", result)
	}
}

func evaluateModifiedSearch(t *testing.T, modify func(string, []contextcore.SearchResult) []contextcore.SearchResult) Result {
	t.Helper()
	root := t.TempDir()
	request := Request{Dataset: datasetID, Project: "research", TopK: 3, WithAnswer: true}
	dataset, err := loadDataset()
	if err != nil {
		t.Fatal(err)
	}
	corpus, err := writeCorpus(root, dataset, request.Project)
	if err != nil {
		t.Fatal(err)
	}
	service, err := contextcore.NewService(root)
	if err != nil {
		t.Fatal(err)
	}
	result, err := evaluate(request, corpus, modifiedSearch{retriever: service, modify: modify})
	if err != nil {
		t.Fatal(err)
	}
	return result
}

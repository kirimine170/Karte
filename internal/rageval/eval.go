package rageval

import (
	"fmt"
	"os"
	"slices"
	"strings"

	"karte/internal/contextcore"
)

const (
	maxTopK      = 20
	evalActorID  = "rag-eval"
	providerName = "lexical-v1"
)

type Request struct {
	Dataset    string `json:"dataset"`
	Project    string `json:"project"`
	TopK       int    `json:"top_k"`
	WithAnswer bool   `json:"with_answer"`
}

type Result struct {
	Request
	Provider         string       `json:"provider"`
	CaseCount        int          `json:"case_count"`
	HitRate          float64      `json:"hit_rate"`
	MRR              float64      `json:"mrr"`
	PermissionPassed bool         `json:"permission_passed"`
	ProvenancePassed bool         `json:"provenance_passed"`
	Passed           bool         `json:"passed"`
	Cases            []CaseResult `json:"cases"`
}

type CaseResult struct {
	ID               string   `json:"id"`
	Query            string   `json:"query"`
	ExpectedDocID    string   `json:"expected_doc_id"`
	Rank             int      `json:"rank"`
	PermissionPassed bool     `json:"permission_passed"`
	ProvenancePassed bool     `json:"provenance_passed"`
	Results          []Source `json:"results"`
	Answer           *Answer  `json:"answer,omitempty"`
}

type Source struct {
	DocID   string  `json:"doc_id"`
	Title   string  `json:"title"`
	Snippet string  `json:"snippet"`
	Score   float64 `json:"score"`
}

type Answer struct {
	Text        string `json:"text"`
	SourceDocID string `json:"source_doc_id"`
	Verified    bool   `json:"verified"`
}

type retriever interface {
	Search(contextcore.Request, contextcore.Policy) ([]contextcore.SearchResult, []contextcore.Diagnostic, string, error)
	Read(contextcore.Request, contextcore.Policy) (*contextcore.Document, []contextcore.Diagnostic, string, error)
}

// Run exercises the canonical retrieval path against the versioned synthetic
// corpus in a temporary root. Its inputs never select the active workspace.
func Run(request Request) (Result, error) {
	dataset, err := loadDataset()
	if err != nil {
		return Result{}, err
	}
	if request.Dataset != dataset.ID {
		return Result{}, fmt.Errorf("unknown evaluation dataset")
	}
	if !slices.Contains(dataset.Projects, request.Project) {
		return Result{}, fmt.Errorf("unknown evaluation project")
	}
	if request.TopK < 1 || request.TopK > maxTopK {
		return Result{}, fmt.Errorf("top_k must be between 1 and %d", maxTopK)
	}
	root, err := os.MkdirTemp("", "karte-rag-eval-")
	if err != nil {
		return Result{}, fmt.Errorf("create evaluation workspace: %w", err)
	}
	defer os.RemoveAll(root)
	corpus, err := writeCorpus(root, dataset, request.Project)
	if err != nil {
		return Result{}, fmt.Errorf("write evaluation corpus: %w", err)
	}
	service, err := contextcore.NewService(root)
	if err != nil {
		return Result{}, fmt.Errorf("open evaluation workspace: %w", err)
	}
	return evaluate(request, corpus, service)
}

func evaluate(request Request, corpus evaluationCorpus, service retriever) (Result, error) {
	actorPolicy := contextcore.ActorPolicy{
		Projects: []string{request.Project}, SensitivityCeiling: "internal",
		DeniedTags: []string{"private"}, ProvenanceTypes: []string{"canonical"},
		Capabilities: []contextcore.Capability{contextcore.CapabilitySearch, contextcore.CapabilityRead},
	}
	policy := contextcore.Policy{
		ProtocolVersion: contextcore.ProtocolVersion,
		Actors:          map[string]contextcore.ActorPolicy{evalActorID: actorPolicy},
	}
	base := contextcore.Request{
		ProtocolVersion: contextcore.ProtocolVersion, RequestID: "rag-eval-v1", CreatedAt: "2026-09-01T00:00:00Z",
		Actor: contextcore.Actor{Type: "tool", ID: evalActorID},
		Scope: contextcore.Scope{Projects: []string{request.Project}, SensitivityCeiling: "restricted"},
	}
	permissionPassed, err := checkPermissions(service, base, policy, actorPolicy, corpus)
	if err != nil {
		return Result{}, fmt.Errorf("evaluate permission coverage: %w", err)
	}
	result := Result{Request: request, Provider: providerName, PermissionPassed: permissionPassed, ProvenancePassed: true}
	answersPassed := true
	for _, sample := range corpus.cases {
		outcome, err := evaluateCase(service, base, policy, corpus, sample, request, permissionPassed)
		if err != nil {
			return Result{}, fmt.Errorf("evaluate case %s: %w", sample.ID, err)
		}
		result.Cases = append(result.Cases, outcome)
		result.PermissionPassed = result.PermissionPassed && outcome.PermissionPassed
		result.ProvenancePassed = result.ProvenancePassed && outcome.ProvenancePassed
		if outcome.Rank > 0 {
			result.HitRate++
			result.MRR += 1 / float64(outcome.Rank)
		}
		if request.WithAnswer {
			answersPassed = answersPassed && outcome.Answer != nil && outcome.Answer.Verified
		}
	}
	result.CaseCount = len(result.Cases)
	result.HitRate /= float64(result.CaseCount)
	result.MRR /= float64(result.CaseCount)
	result.Passed = result.HitRate == 1 && result.PermissionPassed && result.ProvenancePassed && answersPassed
	return result, nil
}

func checkPermissions(service retriever, base contextcore.Request, policy contextcore.Policy, actorPolicy contextcore.ActorPolicy, corpus evaluationCorpus) (bool, error) {
	// All fixtures match this query, so the policy checks are independent of
	// the selected cutoff and relevance judgments of individual cases.
	results, clean, err := search(service, base, policy, "synthetic", maxTopK)
	if err != nil {
		return false, err
	}
	passed := clean
	for _, result := range results {
		_, visible := corpus.visible[result.DocID]
		passed = passed && visible
	}
	for _, docID := range append(slices.Clone(corpus.hidden), "eval-absent") {
		denied, err := readDenied(service, base, policy, docID)
		if err != nil {
			return false, err
		}
		passed = passed && denied
	}

	// Canonical Markdown has canonical provenance. Keep the project and other
	// capabilities constant to test the provenance restriction on its own.
	actorPolicy.ProvenanceTypes = []string{"web"}
	provenancePolicy := contextcore.Policy{
		ProtocolVersion: contextcore.ProtocolVersion,
		Actors:          map[string]contextcore.ActorPolicy{evalActorID: actorPolicy},
	}
	results, clean, err = search(service, base, provenancePolicy, "synthetic", maxTopK)
	if err != nil {
		return false, err
	}
	passed = passed && clean && len(results) == 0
	for docID := range corpus.visible {
		denied, err := readDenied(service, base, provenancePolicy, docID)
		if err != nil {
			return false, err
		}
		passed = passed && denied
	}
	return passed, nil
}

func evaluateCase(service retriever, base contextcore.Request, policy contextcore.Policy, corpus evaluationCorpus, sample fixtureCase, request Request, permissionPassed bool) (CaseResult, error) {
	results, clean, err := search(service, base, policy, sample.Query, request.TopK)
	if err != nil {
		return CaseResult{}, err
	}
	outcome := CaseResult{
		ID: sample.ID, Query: sample.Query, ExpectedDocID: sample.Expected,
		PermissionPassed: permissionPassed && clean, ProvenancePassed: true, Results: []Source{},
	}
	for index, result := range results {
		expected, visible := corpus.visible[result.DocID]
		if !visible {
			outcome.PermissionPassed = false
			continue
		}
		verified, err := verifySource(service, base, policy, result, expected)
		if err != nil {
			return CaseResult{}, err
		}
		outcome.ProvenancePassed = outcome.ProvenancePassed && verified
		outcome.Results = append(outcome.Results, Source{DocID: result.DocID, Title: result.Title, Snippet: result.Snippet, Score: result.Score})
		if result.DocID == sample.Expected && outcome.Rank == 0 {
			outcome.Rank = index + 1
		}
		if request.WithAnswer && index == 0 {
			outcome.Answer = &Answer{
				Text: result.Snippet, SourceDocID: result.DocID,
				Verified: verified && result.DocID == sample.Expected && strings.Contains(result.Snippet, sample.Answer),
			}
		}
	}
	return outcome, nil
}

func search(service retriever, request contextcore.Request, policy contextcore.Policy, query string, topK int) ([]contextcore.SearchResult, bool, error) {
	request.Operation = "search"
	request.Query = &contextcore.SearchQuery{Text: query, TopK: topK}
	results, diagnostics, status, err := service.Search(request, policy)
	if err != nil {
		return nil, false, err
	}
	if status != "ok" {
		return nil, false, fmt.Errorf("unexpected evaluation search status %q", status)
	}
	return results, len(diagnostics) == 0, nil
}

func readDenied(service retriever, request contextcore.Request, policy contextcore.Policy, docID string) (bool, error) {
	request.Operation, request.DocID = "read", &docID
	document, diagnostics, status, err := service.Read(request, policy)
	return status == "denied" && document == nil && len(diagnostics) == 0, err
}

func verifySource(service retriever, request contextcore.Request, policy contextcore.Policy, result contextcore.SearchResult, expected contextcore.ProvenanceRef) (bool, error) {
	request.Operation, request.DocID = "read", &result.DocID
	document, diagnostics, status, err := service.Read(request, policy)
	if err != nil {
		return false, err
	}
	if status != "ok" || document == nil || len(diagnostics) != 0 {
		return false, nil
	}
	return document.DocID == result.DocID && result.Project == document.Project &&
		result.RelativePath == expected.Reference && document.RelativePath == expected.Reference &&
		result.SHA256 == expected.SHA256 && document.SHA256 == expected.SHA256 &&
		slices.Equal(result.Provenance, []contextcore.ProvenanceRef{expected}) && slices.Equal(document.Provenance, result.Provenance) &&
		result.Snippet != "" && strings.Contains(document.Body, result.Snippet), nil
}

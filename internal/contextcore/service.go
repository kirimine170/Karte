package contextcore

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io/fs"
	"karte/internal/canonical"
	"karte/internal/decisionlog"
	"karte/internal/inbox"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
	"unicode"

	fm "karte/internal/frontmatter"
)

const maxCanonicalDocumentBytes = 2 * 1024 * 1024

type indexedDocument struct {
	DecisionStatus  string
	DecisionVersion string
	DocID           string
	Title           string
	Project         string
	Kind            string
	Tags            []string
	Sensitivity     string
	RelativePath    string
	UpdatedAt       string
	SHA256          string
	Body            string
	Provenance      []ProvenanceRef
}

type Service struct {
	dataRoot                      string
	contentRoot                   string
	decisionRecipient             string
	includeCanonicalWithRecipient bool
}

func NewService(dataDir string) (*Service, error) {
	abs, err := filepath.Abs(dataDir)
	if err != nil {
		return nil, fmt.Errorf("resolve Karte data directory: %w", err)
	}
	realRoot, err := filepath.EvalSymlinks(abs)
	if err != nil {
		return nil, fmt.Errorf("resolve Karte data directory symlinks: %w", err)
	}
	return &Service{dataRoot: realRoot, contentRoot: filepath.Join(realRoot, "content")}, nil
}

func (service *Service) Search(request Request, policy Policy) ([]SearchResult, []Diagnostic, string, error) {
	if err := request.Validate(); err != nil {
		return nil, nil, "invalid", err
	}
	effective, err := policy.ResolveFor(request.Actor, request.Scope, CapabilitySearch)
	if err != nil {
		return nil, nil, "invalid", err
	}
	if !effective.Allowed {
		return []SearchResult{}, []Diagnostic{}, "denied", nil
	}
	var documents []indexedDocument
	diagnostics := []Diagnostic{}
	if !service.inboxOnly() || request.Actor.ID == service.decisionRecipient {
		documents, diagnostics, err = service.scan(&request.Actor, service.inboxOnly())
		if err != nil {
			return nil, nil, "invalid", err
		}
	}
	decisions, err := service.decisionDocuments(request.Actor, effective)
	if err != nil {
		return nil, nil, "invalid", err
	}
	documents = append(documents, decisions...)
	decisionTerms, decisionStatus, includeHistory := decisionQuery(*request.Query, effective)
	type rankedDocument struct {
		document indexedDocument
		score    float64
	}
	ranked := make([]rankedDocument, 0, len(documents))
	for _, document := range documents {
		if !effective.permits(document) {
			continue
		}
		query := *request.Query
		if document.DecisionStatus != "" {
			if (!includeHistory && decisionIsHistory(document.DecisionStatus)) ||
				(decisionStatus != "" && decisionStatus != document.DecisionStatus) {
				continue
			}
			query = decisionTerms
		}
		score := lexicalScore(query, document)
		if score > 0 {
			ranked = append(ranked, rankedDocument{document: document, score: score})
		}
	}
	sort.SliceStable(ranked, func(i, j int) bool {
		if ranked[i].score == ranked[j].score {
			return ranked[i].document.DocID < ranked[j].document.DocID
		}
		return ranked[i].score > ranked[j].score
	})
	if len(ranked) > request.Query.TopK {
		ranked = ranked[:request.Query.TopK]
	}
	results := make([]SearchResult, 0, len(ranked))
	for _, item := range ranked {
		document := item.document
		var body string
		if document.DecisionVersion == decisionlog.Version2 {
			body = document.Body
		}
		results = append(results, SearchResult{
			DocID: document.DocID, Title: document.Title, Project: document.Project, Kind: document.Kind,
			Tags: document.Tags, Sensitivity: document.Sensitivity, RelativePath: document.RelativePath,
			UpdatedAt: document.UpdatedAt, SHA256: document.SHA256,
			Snippet: searchSnippet(document, request.Query.Text), Body: body, Score: item.score, Provenance: document.Provenance,
		})
	}
	return results, diagnostics, "ok", nil
}

func (service *Service) Read(request Request, policy Policy) (*Document, []Diagnostic, string, error) {
	if err := request.Validate(); err != nil {
		return nil, nil, "invalid", err
	}
	effective, err := policy.ResolveFor(request.Actor, request.Scope, CapabilityRead)
	if err != nil {
		return nil, nil, "invalid", err
	}
	if !effective.Allowed {
		return nil, []Diagnostic{}, "denied", nil
	}
	var documents []indexedDocument
	diagnostics := []Diagnostic{}
	if decisionlog.ValidID(*request.DocID) {
		documents, err = service.decisionDocuments(request.Actor, effective)
	} else if service.inboxOnly() && request.Actor.ID != service.decisionRecipient {
		return nil, diagnostics, "denied", nil
	} else {
		documents, diagnostics, err = service.scan(&request.Actor, service.inboxOnly())
	}
	if err != nil {
		return nil, nil, "invalid", err
	}
	for _, candidate := range documents {
		if candidate.DocID != *request.DocID {
			continue
		}
		if !effective.permits(candidate) {
			return nil, []Diagnostic{}, "denied", nil
		}
		result := contextDocument(candidate)
		return &result, diagnostics, "ok", nil
	}
	if request.Actor.Type != "human" || !effective.hasCompleteVisibility() {
		return nil, []Diagnostic{}, "denied", nil
	}
	return nil, diagnostics, "not_found", nil
}

func (service *Service) ResourceByRelativePath(relativePath string) (Resource, error) {
	normalized := filepath.ToSlash(filepath.Clean(strings.TrimSpace(relativePath)))
	if normalized == "." || normalized == "" || normalized == ".." || strings.HasPrefix(normalized, "../") || !strings.HasPrefix(normalized, "content/") {
		return Resource{}, fmt.Errorf("canonical document path is invalid")
	}
	documents, _, err := service.scan(nil, false)
	if err != nil {
		return Resource{}, err
	}
	for _, document := range documents {
		if document.RelativePath != normalized {
			continue
		}
		resource := Resource{
			Project: document.Project, Kind: document.Kind, Tags: append([]string(nil), document.Tags...),
			Sensitivity: document.Sensitivity, SHA256: document.SHA256,
		}
		for _, provenance := range document.Provenance {
			resource.ProvenanceTypes = append(resource.ProvenanceTypes, provenance.Type)
		}
		return resource, nil
	}
	return Resource{}, fmt.Errorf("canonical document is not available")
}

func (service *Service) inboxOnly() bool {
	return decisionlog.ValidAgent(service.decisionRecipient) && !service.includeCanonicalWithRecipient
}

func (service *Service) scan(actor *Actor, inboxOnly bool) ([]indexedDocument, []Diagnostic, error) {
	if _, err := os.Stat(service.contentRoot); os.IsNotExist(err) {
		return []indexedDocument{}, []Diagnostic{}, nil
	} else if err != nil {
		return nil, nil, fmt.Errorf("inspect Karte content directory: %w", err)
	}
	var managed map[string]bool
	if err := canonical.WithWriter(service.dataRoot, func(w *canonical.Writer) error { var err error; managed, err = canonical.ManagedPaths(w); return err }); err != nil {
		return nil, nil, err
	}
	counts := map[string]int{}
	documents := make([]indexedDocument, 0)
	err := filepath.WalkDir(service.contentRoot, func(path string, entry fs.DirEntry, walkErr error) error {
		relative, err := filepath.Rel(service.dataRoot, path)
		if err != nil {
			counts["path_escape"]++
			return nil
		}
		inInbox := inbox.IsPath(relative)
		if decisionlog.IsPath(relative) || (inInbox && actor == nil) ||
			(inboxOnly && !inInbox && relative != "content") {
			if entry != nil && entry.IsDir() {
				return filepath.SkipDir
			}
			return nil
		}
		// A scan diagnostic must not disclose an inbox entry to another actor.
		report := func(code string) {
			if !inInbox {
				counts[code]++
			}
		}
		if walkErr != nil {
			report("unreadable_path")
			return nil
		}
		if entry.Type()&os.ModeSymlink != 0 {
			report("symlink_ignored")
			return nil
		}
		if inInbox && !entry.IsDir() && entry.Name() != "message.md" {
			return nil
		}
		if entry.IsDir() || !strings.EqualFold(filepath.Ext(entry.Name()), ".md") {
			return nil
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() {
			report("unreadable_document")
			return nil
		}
		if info.Size() > maxCanonicalDocumentBytes {
			report("document_too_large")
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			report("unreadable_document")
			return nil
		}
		if !inInbox && canonical.IsRecordPath(relative, data, managed) {
			report("v2_record_excluded")
			return nil
		}
		frontmatter, body := fm.ParseFrontMatter(string(data))
		if frontmatter == nil {
			report("invalid_frontmatter")
			return nil
		}
		if inInbox && !canReadInbox(*actor, frontmatter.Raw) {
			return nil
		}
		docID := strings.TrimSpace(frontmatter.DocID)
		if docID == "" {
			report("missing_doc_id")
			return nil
		}
		if decisionlog.ValidID(docID) {
			report("reserved_doc_id")
			return nil
		}
		relativePath := filepath.ToSlash(relative)
		project := rawString(frontmatter.Raw, "project")
		kind := rawString(frontmatter.Raw, "kind")
		if project == "" || kind == "" {
			pathProject, pathKind := projectKindFromPath(relativePath)
			if project == "" {
				project = pathProject
			}
			if kind == "" {
				kind = pathKind
			}
		}
		if !projectPattern.MatchString(project) || strings.TrimSpace(kind) == "" {
			report("invalid_classification")
			return nil
		}
		sensitivity := rawString(frontmatter.Raw, "sensitivity")
		if sensitivity == "" {
			sensitivity = "internal"
		}
		if _, ok := sensitivityRank[sensitivity]; !ok {
			report("invalid_sensitivity")
			return nil
		}
		title := strings.TrimSpace(frontmatter.Title)
		if title == "" {
			title = strings.TrimSuffix(entry.Name(), filepath.Ext(entry.Name()))
		}
		digest := sha256.Sum256(data)
		hash := hex.EncodeToString(digest[:])
		documents = append(documents, indexedDocument{
			DocID: docID, Title: title, Project: project, Kind: kind, Tags: fm.NormalizeTags(frontmatter.Tags),
			Sensitivity: sensitivity, RelativePath: relativePath, UpdatedAt: info.ModTime().UTC().Format(time.RFC3339),
			SHA256: hash, Body: body,
			Provenance: []ProvenanceRef{{Type: "canonical", Reference: relativePath, SHA256: hash}},
		})
		return nil
	})
	if err != nil {
		return nil, nil, fmt.Errorf("scan Karte content: %w", err)
	}

	byDocID := map[string]int{}
	for _, document := range documents {
		byDocID[document.DocID]++
	}
	filtered := documents[:0]
	for _, document := range documents {
		if byDocID[document.DocID] > 1 {
			continue
		}
		filtered = append(filtered, document)
	}
	for _, count := range byDocID {
		if count > 1 {
			counts["duplicate_doc_id"] += count
		}
	}
	sort.Slice(filtered, func(i, j int) bool { return filtered[i].DocID < filtered[j].DocID })
	diagnostics := make([]Diagnostic, 0, len(counts))
	for code, count := range counts {
		if count > 0 {
			diagnostics = append(diagnostics, Diagnostic{Code: code, Count: count})
		}
	}
	sort.Slice(diagnostics, func(i, j int) bool { return diagnostics[i].Code < diagnostics[j].Code })
	return filtered, diagnostics, nil
}

func canReadInbox(actor Actor, metadata map[string]any) bool {
	if actor.Type == "human" && actor.ID == inbox.Local {
		return true
	}
	from, _ := metadata["from"].(map[string]any)
	sender, _ := from["id"].(string)
	return sender != "" && sender == actor.ID
}

func rawString(values map[string]any, key string) string {
	value, _ := values[key].(string)
	return strings.ToLower(strings.TrimSpace(value))
}

func projectKindFromPath(relativePath string) (string, string) {
	parts := strings.Split(relativePath, "/")
	if len(parts) >= 5 && parts[0] == "content" && parts[1] == "projects" {
		return strings.ToLower(parts[2]), strings.ToLower(parts[3])
	}
	if len(parts) >= 2 && parts[0] == "content" {
		return "legacy", "note"
	}
	return "", ""
}

func lexicalScore(query SearchQuery, document indexedDocument) float64 {
	phrase := strings.ToLower(strings.TrimSpace(query.Text))
	if phrase == "" {
		return 1
	}
	title := strings.ToLower(document.Title)
	body := strings.ToLower(document.Body)
	project := strings.ToLower(document.Project)
	kind := strings.ToLower(document.Kind)
	tags := strings.ToLower(strings.Join(document.Tags, " "))
	score := 0.0
	if strings.Contains(title, phrase) {
		score += 8
	}
	if strings.Contains(tags, phrase) {
		score += 5
	}
	if strings.Contains(body, phrase) {
		score += 3
	}
	for _, token := range queryTokens(phrase) {
		if strings.Contains(title, token) {
			score += 3
		}
		if strings.Contains(tags, token) {
			score += 2
		}
		if strings.Contains(project, token) || strings.Contains(kind, token) {
			score += 1
		}
		if strings.Contains(body, token) {
			score += 1
		}
	}
	return score
}

func queryTokens(value string) []string {
	seen := map[string]bool{}
	tokens := []string{}
	for _, token := range strings.FieldsFunc(value, func(r rune) bool {
		return unicode.IsSpace(r) || unicode.IsPunct(r) || unicode.IsSymbol(r)
	}) {
		token = strings.TrimSpace(token)
		if token != "" && !seen[token] {
			seen[token] = true
			tokens = append(tokens, token)
		}
	}
	return tokens
}

func searchSnippet(document indexedDocument, query string) string {
	if document.DecisionStatus == "" {
		return selectSnippet(document.Body, query)
	}
	return truncateRunes(document.Body, 320)
}

func selectSnippet(body, query string) string {
	paragraphs := strings.Split(strings.ReplaceAll(body, "\r\n", "\n"), "\n\n")
	needles := append([]string{strings.ToLower(strings.TrimSpace(query))}, queryTokens(strings.ToLower(query))...)
	for _, paragraph := range paragraphs {
		lower := strings.ToLower(paragraph)
		for _, needle := range needles {
			if needle != "" && strings.Contains(lower, needle) {
				return truncateRunes(strings.TrimSpace(paragraph), 320)
			}
		}
	}
	return truncateRunes(strings.TrimSpace(body), 320)
}

func truncateRunes(value string, limit int) string {
	runes := []rune(value)
	if len(runes) <= limit {
		return value
	}
	return strings.TrimSpace(string(runes[:limit-1])) + "…"
}

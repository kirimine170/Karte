package mcp

import (
	"encoding/json"
	"errors"
	"maps"
	"os"
	"path"
	"reflect"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"gopkg.in/yaml.v3"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
	fm "karte/internal/frontmatter"
)

const (
	reportTool       = "karte_write_report"
	reportBodyLimit  = 256 * 1024
	reportProject    = "agents"
	reportKind       = "report"
	reportProvenance = "canonical"
)

var (
	reportMemberID    = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`)
	reportHash        = regexp.MustCompile(`^[a-f0-9]{64}$`)
	reportFrontmatter = regexp.MustCompile(`\A---[\t \r]*\n(?ms:.*?^(---|\.\.\.)[\t \r]*$)`)
)

func reportToolInfo() map[string]any {
	tool := decisionTool(reportTool, "Write a daily Markdown report for a registered member. Updates require the current file SHA-256.", false,
		[]string{"date", "content"}, map[string]any{
			"member":      map[string]any{"type": "string", "minLength": 1, "description": "Required unless the token is linked to a member."},
			"date":        map[string]any{"type": "string", "format": "date"},
			"title":       map[string]any{"type": "string"},
			"content":     map[string]any{"type": "string", "minLength": 1, "maxLength": reportBodyLimit, "description": "Markdown without frontmatter, at most 256 KiB in UTF-8."},
			"sensitivity": map[string]any{"type": "string", "enum": []string{"public", "internal"}, "default": "internal"},
			"tags":        map[string]any{"type": "array", "maxItems": 16, "items": map[string]any{"type": "string", "minLength": 1, "maxLength": 128}},
			"base_sha256": map[string]any{"type": "string", "pattern": reportHash.String()},
		})
	tool["annotations"].(map[string]any)["destructiveHint"] = true
	return tool
}

type reportInput struct {
	Member      *string  `json:"member"`
	Date        string   `json:"date"`
	Title       string   `json:"title"`
	Content     string   `json:"content"`
	Sensitivity *string  `json:"sensitivity"`
	Tags        []string `json:"tags"`
	Base        *string  `json:"base_sha256"`
}

type reportResult struct {
	Status string `json:"status"`
	DocID  string `json:"doc_id"`
	Path   string `json:"relative_path"`
	SHA256 string `json:"sha256"`
	Action string `json:"action"`
}

func (s *Server) writeReport(raw json.RawMessage) (any, error) {
	actor := contextcore.Actor{Type: "tool", ID: s.scope.Actor}
	var result reportResult
	var err error
	if !s.sharedContext {
		err = &toolError{Status: "denied", Code: "unauthorized"}
	} else {
		var policy contextcore.Policy
		_, policy, err = s.currentScope()
		if errors.Is(err, decisionlog.ErrAgentUnauthorized) {
			err = &toolError{Status: "denied", Code: "unauthorized"}
		} else if err != nil {
			err = &toolError{Status: "error", Code: "policy_reload_failed"}
		} else if grant, _ := policy.ActorGrant(actor.ID); !slices.Contains(grant.Capabilities, contextcore.CapabilityWrite) {
			err = &toolError{Status: "denied", Code: "unauthorized"}
		} else {
			result, err = saveReport(s.dataRoot, policy, actor, raw)
		}
	}

	status, code, count := "ok", "", 1
	if err != nil {
		status, code, count = "error", "report_failed", 0
		var failure *toolError
		if errors.As(err, &failure) {
			status, code = failure.Status, failure.Code
		}
	}
	if auditErr := contextcore.RecordAudit(s.dataRoot, newRequestID(), actor, "write", status, count, code); auditErr != nil {
		return nil, errors.Join(err, auditErr)
	}
	return result, err
}

func saveReport(root string, policy contextcore.Policy, actor contextcore.Actor, raw json.RawMessage) (reportResult, error) {
	invalid := &toolError{Status: "invalid", Code: "invalid_arguments"}
	denied := &toolError{Status: "denied", Code: "unauthorized"}
	var result reportResult
	var input reportInput
	if err := decodeDecisionArgs(raw, &input); err != nil {
		return result, invalid
	}
	date, err := time.Parse(time.DateOnly, input.Date)
	bodyStart := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(input.Content), "\ufeff"))
	if err != nil || date.Format(time.DateOnly) != input.Date || date.Year() == 0 ||
		strings.TrimSpace(input.Content) == "" ||
		len(input.Content) > reportBodyLimit || strings.ContainsRune(input.Content, 0) ||
		reportFrontmatter.MatchString(bodyStart) ||
		(input.Base != nil && !reportHash.MatchString(*input.Base)) {
		return result, invalid
	}

	sensitivity := "internal"
	if input.Sensitivity != nil {
		sensitivity = *input.Sensitivity
	}
	if sensitivity != "public" && sensitivity != "internal" || len(input.Tags) > 16 {
		return result, invalid
	}
	tags := []string{"report", "daily"}
	for _, tag := range input.Tags {
		if strings.ContainsAny(tag, ",\r\n\x00") {
			return result, invalid
		}
		tag = strings.ToLower(fm.NormalizeTag(tag))
		if tag == "" || utf8.RuneCountInString(tag) > 128 {
			return result, invalid
		}
		if !slices.Contains(tags, tag) {
			tags = append(tags, tag)
		}
	}
	authorize := func(sensitivity string, tags []string) bool {
		grant, err := policy.Authorize(actor, contextcore.CapabilityWrite, contextcore.Resource{
			Project: reportProject, Kind: reportKind, Sensitivity: sensitivity,
			Tags: tags, ProvenanceTypes: []string{reportProvenance},
		})
		return err == nil && grant.Allowed
	}
	if !authorize(sensitivity, tags) {
		return result, denied
	}

	err = canonical.WithWriter(root, func(w *canonical.Writer) error {
		registry, err := decisionlog.LoadMembers(w)
		if err != nil {
			return err
		}
		memberInput, attribution, err := registry.AgentMember(actor.ID, input.Member, "teikoku")
		if errors.Is(err, decisionlog.ErrMemberMismatch) {
			return &toolError{Status: "denied", Code: "member_mismatch"}
		}
		if err != nil {
			return err
		}
		if strings.TrimSpace(memberInput) == "" {
			return invalid
		}
		member := registry.ReportMember(memberInput)
		if member.Name == "" {
			return &toolError{Status: "denied", Code: "unknown_member"}
		}
		if !reportMemberID.MatchString(member.ID) {
			return &toolError{Status: "denied", Code: "invalid_member_id"}
		}
		result = reportResult{Status: "ok", DocID: "report-" + member.ID + "-" + input.Date,
			Path: path.Join("content", reportProject, member.ID, "reports", input.Date+".md"), Action: "created"}
		now := time.Now().UTC().Format(time.RFC3339)
		created := now
		var expected *string
		conflict := &toolError{Status: "conflict", Code: "conflict"}
		readCurrent := func() (hash, created string, err error) {
			old, err := w.ReadLimit(result.Path, 2*1024*1024)
			if err != nil {
				return "", "", err
			}
			meta, _ := fm.ParseFrontMatter(string(old))
			if meta == nil || meta.DocID != result.DocID || meta.Raw["author_id"] != member.ID ||
				meta.Raw["project"] != reportProject || meta.Raw["kind"] != reportKind {
				return "", "", denied
			}
			oldSensitivity, _ := meta.Raw["sensitivity"].(string)
			if !authorize(oldSensitivity, fm.NormalizeTags(meta.Tags)) {
				return "", "", denied
			}
			created, _ = meta.Raw["created_at"].(string)
			return canonical.Hash(old), created, nil
		}
		hash, createdAt, err := readCurrent()
		switch {
		case err == nil:
			conflict.SHA256 = hash
			if input.Base == nil || *input.Base != hash {
				return conflict
			}
			expected = &hash
			created = createdAt
			if _, err := time.Parse(time.RFC3339, created); err != nil {
				return err
			}
			result.Action = "updated"
		case !errors.Is(err, os.ErrNotExist):
			return err
		case input.Base != nil:
			return conflict
		}
		title := strings.TrimSpace(input.Title)
		if title == "" {
			title = member.Name + " の日報 " + input.Date
		}
		fields := map[string]any{
			"project": reportProject, "kind": reportKind,
			"sensitivity": sensitivity, "author": member.Name, "author_id": member.ID,
			"actor": actor.ID, "self_declared": attribution == decisionlog.SelfDeclared, "created_at": created, "updated_at": now,
			"provenance": map[string]any{"type": reportProvenance, "actor": actor.ID},
		}
		header := maps.Clone(fields)
		header["doc_id"], header["title"], header["tags"] = result.DocID, title, tags
		var node yaml.Node
		if err := node.Encode(header); err != nil {
			return err
		}
		// Escaped quotes inside values keep the legacy frontmatter parser from
		// treating them as the start of a quoted value after a colon.
		quoteReportStrings(&node)
		encoded, err := yaml.Marshal(&node)
		if err != nil {
			return err
		}
		data := []byte("---\n" + string(encoded) + "---\n\n" + input.Content)
		parsed, _ := fm.ParseFrontMatter(string(data))
		want := &fm.FrontMatter{DocID: result.DocID, Title: title, Tags: strings.Join(tags, ","), Raw: fields}
		if !reflect.DeepEqual(parsed, want) {
			return invalid
		}
		if err := w.WriteCAS(result.Path, expected, data, 0600); errors.Is(err, canonical.ErrConflict) {
			hash, _, readErr := readCurrent()
			if readErr != nil && !errors.Is(readErr, os.ErrNotExist) {
				return readErr
			}
			conflict.SHA256 = hash
			return conflict
		} else if err != nil {
			return err
		}
		result.SHA256 = canonical.Hash(data)
		return nil
	})
	return result, err
}

func quoteReportStrings(node *yaml.Node) {
	if node.Kind == yaml.ScalarNode && node.ShortTag() == "!!str" {
		node.Style = yaml.DoubleQuotedStyle
	}
	for _, child := range node.Content {
		quoteReportStrings(child)
	}
}

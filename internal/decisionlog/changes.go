package decisionlog

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"

	"karte/internal/canonical"
)

var ErrDecisionNotFound = errors.New("decision not found")

type Conflict struct {
	SHA256 string
}

func (err *Conflict) Error() string { return "decision conflict" }

type WriteResult struct {
	ID     string    `json:"decision_id"`
	SHA256 string    `json:"sha256"`
	Status string    `json:"status"`
	Flags  []string  `json:"flags"`
	Member MemberRef `json:"member"`
}

// WriteAccess checks the submitted record and any existing targets.
type WriteAccess func(record Record, existing bool) error

type RecordInput struct {
	Member       *string  `json:"member"`
	Business     string   `json:"business"`
	Title        string   `json:"title"`
	Content      string   `json:"content"`
	Date         string   `json:"date"`
	Status       string   `json:"status,omitempty"`
	Owner        string   `json:"owner,omitempty"`
	Participants []string `json:"participants,omitempty"`
	Related      []string `json:"related,omitempty"`
	Sources      []Source `json:"sources"`
	Supersedes   string   `json:"supersedes,omitempty"`
	BaseSHA256   string   `json:"base_sha256,omitempty"`
	RequestID    string   `json:"request_id,omitempty"`
}

func NewID(business string, member MemberRef, createdAt, title string) string {
	key := member.ID
	if key == "" {
		key = member.Name
	}
	return IDPrefix + canonical.Hash([]byte(strings.Join([]string{"v" + Version2, business, key, createdAt, title}, "\x00")))
}

func RecordDecision(w *canonical.Writer, input RecordInput, actor string, now time.Time, authorize WriteAccess) (WriteResult, error) {
	if !ValidAgent(actor) || !validRequestID(input.RequestID) ||
		(input.Supersedes != "" && (!ValidID(input.Supersedes) || !validHash(input.BaseSHA256))) ||
		(input.Supersedes == "" && input.BaseSHA256 != "") {
		return WriteResult{}, fmt.Errorf("invalid arguments for recording a decision")
	}
	if input.Status == "" {
		input.Status = Decided
	}
	if !active(input.Status) {
		return WriteResult{}, fmt.Errorf("new decision status must be decided or open")
	}
	entries, err := List(w)
	if err != nil {
		return WriteResult{}, err
	}
	registry, err := LoadMembers(w)
	if err != nil {
		return WriteResult{}, err
	}
	memberInput, attribution, err := registry.AgentMember(actor, input.Member, registry.primaryNamespace(input.Business))
	if err != nil {
		return WriteResult{}, err
	}
	if strings.TrimSpace(memberInput) == "" {
		return WriteResult{}, fmt.Errorf("decision member is required")
	}
	requestHash, err := fingerprint("record", input)
	if err != nil {
		return WriteResult{}, err
	}
	if result, err := replay(w, entries, actor, input.RequestID, requestHash, false, authorize); result != nil || err != nil {
		if result != nil {
			return *result, err
		}
		return WriteResult{}, err
	}
	settings, err := LoadSettings(w)
	if err != nil {
		return WriteResult{}, err
	}
	label, ok := settings.businessLabels()[input.Business]
	if !ok {
		return WriteResult{}, fmt.Errorf("decision business is not configured")
	}
	member, flags := registry.Resolve(memberInput, input.Business)
	owner := member
	if input.Owner != "" {
		ref, resolved := registry.Resolve(input.Owner, input.Business)
		owner, flags = ref, joinFlags(flags, resolved...)
	}
	participants, resolved, err := resolveParticipants(registry, input.Participants, input.Business)
	if err != nil {
		return WriteResult{}, err
	}
	flags = joinFlags(flags, resolved...)
	at := now.UTC().Format(time.RFC3339Nano)
	reviewer := settings.Decider
	if reviewer == "" {
		reviewer = Reviewer
	}
	record := Record{
		Version: Version2, Date: input.Date, Business: input.Business, BusinessLabel: label,
		Title: input.Title, Content: input.Content, Status: input.Status, Decider: reviewer,
		Owner: &owner, ProposedBy: &member, Participants: participants, Related: input.Related,
		Sources: input.Sources, Supersedes: input.Supersedes, Confidence: "unverified",
		Visibility: Private, VisibilityTags: []string{Internal}, UpdatedAt: at, CreatedAt: at,
		Attribution: attribution, Approval: &Approval{State: Unapproved},
	}
	record.ID = NewID(record.Business, member, at, record.Title)
	if entryByID(entries, record.ID).ID != "" {
		return WriteResult{}, &Conflict{}
	}
	flags = restrict(settings, &record, flags)
	if err := record.Validate(); err != nil {
		return WriteResult{}, err
	}
	if err := authorize(record, false); err != nil {
		return WriteResult{}, err
	}
	var lines []historyLine
	if input.Supersedes != "" {
		prior := entryByID(entries, input.Supersedes)
		if prior.ID == "" {
			return WriteResult{}, &Conflict{}
		}
		if err := authorize(prior.Record, true); err != nil {
			if errors.Is(err, ErrDecisionNotFound) {
				return WriteResult{}, &Conflict{}
			}
			return WriteResult{}, err
		}
		if prior.Business != record.Business || !active(prior.Status) || prior.SHA256 != input.BaseSHA256 {
			return WriteResult{}, &Conflict{SHA256: prior.SHA256}
		}
		flags = joinFlags(flags, changeFlags(registry, prior.Record, member)...)
		line := agentLine(prior.ID, "superseded", actor, at, input.RequestID, member, attribution, flags)
		line.Before, line.After = prior.SHA256, prior.SHA256
		lines = append(lines, line)
	}
	line := agentLine(record.ID, "created", actor, at, input.RequestID, member, attribution, flags)
	line.setReplay(requestHash, record.Status)
	result, err := saveChange(w, record, nil, append(lines, line)...)
	return WriteResult{ID: result.ID, SHA256: result.SHA256, Status: record.Status, Flags: flags, Member: member}, err
}

type UpdateInput struct {
	ID           string    `json:"decision_id"`
	BaseSHA256   string    `json:"base_sha256"`
	Member       *string   `json:"member"`
	Action       string    `json:"action"`
	RequestID    string    `json:"request_id,omitempty"`
	Title        *string   `json:"title,omitempty"`
	Content      *string   `json:"content,omitempty"`
	Status       *string   `json:"status,omitempty"`
	Owner        *string   `json:"owner,omitempty"`
	Participants *[]string `json:"participants,omitempty"`
	Related      *[]string `json:"related,omitempty"`
	AddSources   []Source  `json:"add_sources,omitempty"`
}

func UpdateDecision(w *canonical.Writer, input UpdateInput, actor string, now time.Time, authorize WriteAccess) (WriteResult, error) {
	hasEdits := input.Title != nil || input.Content != nil || input.Status != nil || input.Owner != nil ||
		input.Participants != nil || input.Related != nil || input.AddSources != nil
	if !ValidAgent(actor) || !ValidID(input.ID) || !validHash(input.BaseSHA256) ||
		!validRequestID(input.RequestID) || (input.Action != "edit" && input.Action != "withdraw") || (input.Action == "edit") != hasEdits {
		return WriteResult{}, fmt.Errorf("invalid arguments for updating a decision")
	}
	entries, err := List(w)
	if err != nil {
		return WriteResult{}, err
	}
	prior := entryByID(entries, input.ID)
	if prior.ID == "" {
		return WriteResult{}, ErrDecisionNotFound
	}
	if err := authorize(prior.Record, true); err != nil {
		return WriteResult{}, err
	}
	registry, err := LoadMembers(w)
	if err != nil {
		return WriteResult{}, err
	}
	memberInput, attribution, err := registry.AgentMember(actor, input.Member, registry.primaryNamespace(prior.Business))
	if err != nil {
		return WriteResult{}, err
	}
	if strings.TrimSpace(memberInput) == "" {
		return WriteResult{}, fmt.Errorf("decision member is required")
	}
	requestHash, err := fingerprint("update", input)
	if err != nil {
		return WriteResult{}, err
	}
	if result, err := replay(w, entries, actor, input.RequestID, requestHash, true, authorize); result != nil || err != nil {
		if result != nil {
			return *result, err
		}
		return WriteResult{}, err
	}
	if prior.SHA256 != input.BaseSHA256 || prior.Status == Superseded {
		return WriteResult{}, &Conflict{SHA256: prior.SHA256}
	}
	settings, err := LoadSettings(w)
	if err != nil {
		return WriteResult{}, err
	}
	record := prior.stored
	member, flags := registry.Resolve(memberInput, record.Business)
	flags = joinFlags(flags, changeFlags(registry, record, member)...)
	event := "withdrawn"
	if input.Action == "edit" {
		event = "updated"
		record, flags, err = editDecision(record, input, registry, flags)
		if err != nil {
			return WriteResult{}, err
		}
	} else {
		record.Status = Withdrawn
	}
	record.UpdatedAt = now.UTC().Format(time.RFC3339Nano)
	flags = restrict(settings, &record, flags)
	if err := authorize(record, false); err != nil {
		return WriteResult{}, err
	}
	line := agentLine(record.ID, event, actor, record.UpdatedAt, input.RequestID, member, attribution, flags)
	line.Before = prior.SHA256
	line.setReplay(requestHash, record.Status)
	result, err := saveChange(w, record, &prior.SHA256, line)
	return WriteResult{ID: result.ID, SHA256: result.SHA256, Status: record.Status, Flags: flags, Member: member}, err
}

func editDecision(record Record, input UpdateInput, registry Registry, flags []string) (Record, []string, error) {
	if record.Version != Version2 {
		return Record{}, nil, fmt.Errorf("version 0.1 decisions only support withdrawal")
	}
	if input.Title != nil {
		record.Title = *input.Title
	}
	if input.Content != nil {
		record.Content = *input.Content
	}
	if input.Status != nil {
		if !active(*input.Status) {
			return Record{}, nil, fmt.Errorf("edited decision status must be decided or open")
		}
		record.Status = *input.Status
	}
	if input.Owner != nil {
		owner, resolved := registry.Resolve(*input.Owner, record.Business)
		record.Owner, flags = &owner, joinFlags(flags, resolved...)
	}
	if input.Participants != nil {
		participants, resolved, err := resolveParticipants(registry, *input.Participants, record.Business)
		if err != nil {
			return Record{}, nil, err
		}
		record.Participants, flags = participants, joinFlags(flags, resolved...)
	}
	if input.Related != nil {
		record.Related = *input.Related
	}
	if len(input.AddSources) > 64 {
		return Record{}, nil, fmt.Errorf("too many additional decision sources")
	}
	for _, source := range input.AddSources {
		if !ValidSourceURL(source.URL) || !validHash(source.SHA256) {
			return Record{}, nil, fmt.Errorf("invalid additional decision source")
		}
	}
	record.Sources = MergeSources(record.Sources, input.AddSources)
	if record.Approval.State == Approved {
		record.Approval = &Approval{State: Unapproved}
	}
	return record, flags, nil
}

func resolveParticipants(registry Registry, inputs []string, business string) ([]MemberRef, []string, error) {
	if len(inputs) > 32 {
		return nil, nil, fmt.Errorf("too many decision participants")
	}
	var members []MemberRef
	var flags []string
	for _, input := range inputs {
		ref, resolved := registry.Resolve(input, business)
		if err := ref.validate(); err != nil {
			return nil, nil, err
		}
		members = append(members, ref)
		flags = joinFlags(flags, resolved...)
	}
	return members, flags, nil
}

func active(status string) bool { return status == Open || status == Decided }

func entryByID(entries []Entry, id string) Entry {
	for _, entry := range entries {
		if entry.ID == id {
			return entry
		}
	}
	return Entry{}
}

func restrict(settings Settings, record *Record, flags []string) []string {
	if settings.requiresPrivate(*record) {
		record.Visibility = Private
		record.PublicationRestriction = WorkspacePrivate
		flags = joinFlags(flags, "workspace_private")
	}
	return flags
}

func changeFlags(registry Registry, record Record, member MemberRef) []string {
	var flags []string
	if record.Owner != nil && !registry.sameMember(member, *record.Owner) {
		flags = append(flags, "other_owner")
	}
	if record.Approval != nil && record.Approval.State == Approved {
		flags = append(flags, "overrode_approved")
	}
	return flags
}

func joinFlags(flags []string, more ...string) []string {
	for _, flag := range more {
		if !slices.Contains(flags, flag) {
			flags = append(flags, flag)
		}
	}
	return flags
}

func agentLine(id, event, actor, at, requestID string, member MemberRef, attribution string, flags []string) historyLine {
	return historyLine{HistoryEvent: HistoryEvent{
		Version: Version2, Event: event, DecisionID: id, At: at, Actor: actor,
		Member: &member, Attribution: attribution, RequestID: requestID, Flags: flags,
	}}
}

func (line *historyLine) setReplay(hash, status string) {
	if line.RequestID != "" {
		line.RequestHash, line.Status = hash, status
	}
}

func fingerprint(operation string, input any) (string, error) {
	data, err := json.Marshal(input)
	if err != nil {
		return "", err
	}
	return canonical.Hash(append([]byte(operation+"\x00"), data...)), nil
}

func replay(w *canonical.Writer, entries []Entry, actor, requestID, hash string, existing bool, authorize WriteAccess) (*WriteResult, error) {
	if requestID == "" {
		return nil, nil
	}
	files, err := w.Entries(historyDir)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	for _, file := range files {
		id, ok := strings.CutSuffix(file.Name(), ".jsonl")
		if !ok || !ValidID(id) {
			continue
		}
		_, lines, err := readHistory(w, id)
		if err != nil {
			return nil, err
		}
		for _, line := range lines {
			if line.Actor != actor || line.RequestID != requestID || line.RequestHash == "" {
				continue
			}
			entry := entryByID(entries, id)
			if entry.ID == "" || authorize(entry.Record, existing) != nil {
				return nil, ErrDecisionNotFound
			}
			if line.RequestHash != hash {
				return nil, &Conflict{}
			}
			return &WriteResult{ID: id, SHA256: line.After, Status: line.Status, Flags: line.Flags, Member: *line.Member}, nil
		}
	}
	return nil, nil
}

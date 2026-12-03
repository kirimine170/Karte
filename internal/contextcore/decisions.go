package contextcore

import (
	"fmt"
	"slices"
	"strings"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
	"karte/internal/ephyoutbox"
)

func decisionTags(record decisionlog.Record) []string {
	tags := []string{"decision-log", "decision:" + record.Status}
	if decisionIsHistory(record.Status) {
		tags = append(tags, "decision:history")
	}
	if record.Version == decisionlog.Version2 {
		tags = append(tags, "approval:"+record.Approval.State)
		members := append([]decisionlog.MemberRef{*record.ProposedBy, *record.Owner}, record.Participants...)
		for _, member := range members {
			if member.ID != "" {
				tag := "member:" + member.Namespace + ":" + member.ID
				if !slices.ContainsFunc(tags, func(s string) bool { return strings.ToLower(s) == strings.ToLower(tag) }) {
					tags = append(tags, tag)
				}
			}
		}
	}
	return tags
}

func decisionPolicyResource(record decisionlog.Record) Resource {
	return Resource{
		Project: record.Business, Kind: "decision", Sensitivity: record.ContextSensitivity(),
		Tags: decisionTags(record), ProvenanceTypes: []string{"meeting-summary"},
	}
}

// CheckAgentDecisionProposal applies the same grant when queuing and receiving a draft.
func CheckAgentDecisionProposal(policy Policy, actor Actor, business string) error {
	grant, err := policy.Authorize(actor, CapabilityPropose, Resource{
		Project: business, Kind: "decision", Sensitivity: decisionlog.Internal,
		Tags: []string{"decision-log", "decision:open"}, ProvenanceTypes: []string{"meeting-summary"},
	})
	if err != nil || !grant.Allowed {
		return decisionlog.ErrAgentUnauthorized
	}
	return nil
}

// CheckDecisionPolicy applies the current Workspace policy to a local decision action.
func CheckDecisionPolicy(policy Policy, record decisionlog.Record, capability Capability) error {
	return checkDecisionPolicy(policy, Actor{Type: "human", ID: "local-human"}, record, capability)
}

func checkDecisionPolicy(policy Policy, actor Actor, record decisionlog.Record, capability Capability) error {
	authorization, err := policy.Authorize(actor, capability, decisionPolicyResource(record))
	if err != nil {
		return err
	}
	if !authorization.Allowed {
		return fmt.Errorf("decision is unavailable under the active Personal Context policy")
	}
	return nil
}

// LocalDecisionReview checks the human grant before listing or changing records.
func LocalDecisionReview(policy Policy) (func(decisionlog.Record) error, error) {
	actor := Actor{Type: "human", ID: "local-human"}
	if _, ok := policy.Actors[decisionlog.LocalActor]; ok {
		actor.ID = decisionlog.LocalActor
	}
	scope, err := policy.ResolveFor(actor, Scope{SensitivityCeiling: "restricted"}, CapabilityReview)
	if err != nil {
		return nil, err
	}
	if !scope.Allowed {
		return nil, fmt.Errorf("local decision review is not authorized")
	}
	return func(record decisionlog.Record) error {
		return checkDecisionPolicy(policy, actor, record, CapabilityReview)
	}, nil
}

// AcceptPendingDecision is the local, noninteractive counterpart of the review UI.
func AcceptPendingDecision(root, candidateID, recipient string) (*ephyoutbox.Receipt, error) {
	if !decisionlog.ValidID(candidateID) || (recipient != "" && !decisionlog.ValidAgent(recipient)) {
		return nil, fmt.Errorf("invalid decision ID or share recipient")
	}
	policy, err := LoadPolicy(root)
	if err != nil {
		return nil, err
	}
	return decisionlog.FinishReview(root, candidateID, decisionlog.ReviewOptions{
		Authorize: func(record decisionlog.Record) error {
			return CheckDecisionPolicy(policy, record, CapabilityReview)
		},
		Edit: func(record decisionlog.Record) (decisionlog.Record, error) {
			record.Status = decisionlog.Decided
			if recipient != "" {
				record.VisibilityTags = []string{decisionlog.BaseAgent(recipient)}
				grant, err := policy.Authorize(Actor{Type: "tool", ID: recipient}, CapabilityRead, decisionPolicyResource(record))
				if err != nil {
					return decisionlog.Record{}, err
				}
				if !grant.Allowed || !record.VisibleTo(record.VisibilityTags) {
					return decisionlog.Record{}, fmt.Errorf("decision cannot be shared with the requested recipient under the active policy")
				}
			}
			return record, nil
		},
		AcceptMessage: "Accepted by local automation.",
	})
}

// WithDecisionRecipient binds an authenticated transport to a decision
// recipient. The file-backed Context request cannot set this value.
func (service *Service) WithDecisionRecipient(recipient string) *Service {
	bound := *service
	bound.decisionRecipient = recipient
	return &bound
}

// WithSharedContextRecipient retains the decision visibility filter while
// also enabling ordinary canonical Markdown for an explicitly authenticated
// agent. The caller must still authorize every search/read with live policy.
// WithDecisionRecipient also allows the sender to read their inbox messages.
func (service *Service) WithSharedContextRecipient(recipient string) *Service {
	bound := service.WithDecisionRecipient(recipient)
	bound.includeCanonicalWithRecipient = true
	return bound
}

func (service *Service) decisionDocuments(actor Actor, scope EffectiveScope) ([]indexedDocument, error) {
	localHuman := actor.Type == "human" && actor.ID == "local-human"
	var tags []string
	if actor.Type == "ephy" && actor.ID == "ephy" ||
		actor.Type == "tool" && service.decisionRecipient == decisionlog.Public {
		tags = []string{decisionlog.Public}
	}
	authenticatedAgent := actor.Type == "tool" && actor.ID == service.decisionRecipient && decisionlog.ValidAgent(actor.ID)
	if authenticatedAgent {
		tags = []string{decisionlog.Public, decisionlog.Internal, decisionlog.BaseAgent(actor.ID)}
	}
	return service.decisionDocumentsFor(scope, localHuman, tags, authenticatedAgent, nil)
}

func (service *Service) ExportDecisions(actor Actor, policy Policy, recipient string) ([]Document, error) {
	if recipient != decisionlog.Public && !decisionlog.ValidAgent(recipient) {
		return nil, fmt.Errorf("invalid decision export recipient")
	}
	scope, err := policy.ResolveFor(actor, Scope{SensitivityCeiling: "restricted"}, CapabilityExport)
	if err != nil {
		return nil, err
	}
	if !scope.Allowed {
		return nil, fmt.Errorf("decision export is not authorized")
	}
	tags := []string{decisionlog.Public}
	var recipientScope *EffectiveScope
	if recipient != decisionlog.Public {
		tags = append(tags, decisionlog.BaseAgent(recipient))
		if _, configured := policy.ActorGrant(recipient); configured {
			grant, err := policy.ResolveFor(Actor{Type: "tool", ID: recipient}, Scope{SensitivityCeiling: "restricted"}, CapabilityRead)
			if err != nil {
				return nil, err
			}
			recipientScope = &grant
			tags = append(tags, decisionlog.Internal)
		}
	}
	entries, err := service.decisionDocumentsFor(scope, false, tags, recipientScope != nil, recipientScope)
	if err != nil {
		return nil, err
	}
	documents := make([]Document, 0, len(entries))
	for _, entry := range entries {
		documents = append(documents, contextDocument(entry))
	}
	return documents, nil
}

func contextDocument(candidate indexedDocument) Document {
	return Document{
		DocID: candidate.DocID, Title: candidate.Title, Project: candidate.Project, Kind: candidate.Kind,
		Tags: candidate.Tags, Sensitivity: candidate.Sensitivity, RelativePath: candidate.RelativePath,
		UpdatedAt: candidate.UpdatedAt, SHA256: candidate.SHA256, Body: candidate.Body, Provenance: candidate.Provenance,
	}
}

func (service *Service) decisionDocumentsFor(scope EffectiveScope, localHuman bool, recipientTags []string, businessRecipient bool, recipientScope *EffectiveScope) ([]indexedDocument, error) {
	var entries []decisionlog.Entry
	err := canonical.WithWriter(service.dataRoot, func(w *canonical.Writer) error {
		var err error
		entries, err = decisionlog.List(w)
		return err
	})
	if err != nil {
		return nil, fmt.Errorf("decision log is unavailable: %w", err)
	}

	documents := make([]indexedDocument, 0, len(entries))
	visible := make(map[string]bool)
	for _, entry := range entries {
		tags := recipientTags
		businessScope := scope
		if recipientScope != nil {
			businessScope = *recipientScope
		}
		if businessRecipient && (businessScope.AllProjects || businessScope.Projects[entry.Business]) {
			tags = append(append([]string(nil), tags...), "business:"+entry.Business)
		}
		if !localHuman && !entry.VisibleTo(tags) {
			continue
		}
		label := decisionlog.StatusLabel(entry.Status)
		document := indexedDocument{
			DocID: entry.ID, Title: truncateRunes(entry.Content, 160),
			Project: entry.Business, Kind: "decision",
			Tags:        decisionTags(entry.Record),
			Sensitivity: entry.ContextSensitivity(), RelativePath: decisionlog.Path(entry.ID),
			UpdatedAt: entry.UpdatedAt, SHA256: entry.SHA256, DecisionStatus: entry.Status,
			Body: fmt.Sprintf("状態　%s\n事業　%s\n日付　%s\n決定者　%s\n\n%s", label, entry.DisplayBusiness(), entry.Date, entry.Decider, entry.Content),
		}
		if entry.Version == decisionlog.Version2 {
			document.Title = entry.Title
			document.Body = fmt.Sprintf("件名　%s\n担当　%s\n提案者　%s\n承認　%s\n%s",
				entry.Title, entry.Owner.Name, entry.ProposedBy.Name, entry.Approval.State, document.Body)
			document.DecisionVersion = entry.Version
		}
		for _, source := range entry.Sources {
			document.Provenance = append(document.Provenance, ProvenanceRef{
				Type: "meeting-summary", Reference: source.URL, SHA256: source.SHA256,
			})
		}
		if recipientScope != nil && !recipientScope.permits(document) {
			continue
		}
		// Relationship visibility follows the actor's policy. Request tag filters
		// only select results and do not hide permitted links to a different state.
		linkScope := scope
		linkScope.RequestedTags = nil
		if linkScope.permits(document) {
			visible[entry.ID] = true
		}
		if scope.permits(document) {
			documents = append(documents, document)
		}
	}
	byID := make(map[string]decisionlog.Entry, len(entries))
	for _, entry := range entries {
		byID[entry.ID] = entry
	}
	for i := range documents {
		document := &documents[i]
		entry := byID[document.DocID]
		if visible[entry.Supersedes] {
			document.Body += "\n\n置換元　" + entry.Supersedes
		}
		if visible[entry.ReplacedBy] {
			document.Body += "\n\n置換先　" + entry.ReplacedBy
		}
		document.SHA256 = canonical.Hash([]byte(entry.SHA256 + "\n" + document.Body))
	}
	return documents, nil
}

func decisionIsHistory(status string) bool {
	return status == decisionlog.Withdrawn || status == decisionlog.Superseded
}

func decisionQuery(query SearchQuery, scope EffectiveScope) (SearchQuery, string, bool) {
	history := scope.RequestedTags["decision:history"] || scope.RequestedTags["decision:withdrawn"] || scope.RequestedTags["decision:superseded"]
	status := ""
	words := []string{}
	for _, word := range strings.Fields(query.Text) {
		switch word {
		case "履歴":
			history = true
		case "未決":
			status = decisionlog.Open
		case "決定":
			status = decisionlog.Decided
		case "撤回":
			status, history = decisionlog.Withdrawn, true
		case "置換":
			status, history = decisionlog.Superseded, true
		default:
			words = append(words, word)
		}
	}
	query.Text = strings.Join(words, " ")
	return query, status, history
}

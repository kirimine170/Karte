package contextcore

import (
	"karte/internal/canonical"
	"karte/internal/decisionlog"
)

func agentCanSeeDecision(actor Actor, record decisionlog.Record) bool {
	return actor.Type == "tool" && decisionlog.ValidAgent(actor.ID) &&
		record.VisibleTo([]string{decisionlog.Public, decisionlog.Internal, decisionlog.BaseAgent(actor.ID), "business:" + record.Business})
}

func CheckAgentDecisionWrite(policy Policy, actor Actor, record decisionlog.Record, existing bool) error {
	if existing && !agentCanSeeDecision(actor, record) {
		return decisionlog.ErrDecisionNotFound
	}
	grant, err := policy.Authorize(actor, CapabilityRecord, decisionPolicyResource(record))
	if err != nil {
		return err
	}
	if !grant.Allowed {
		if existing {
			return decisionlog.ErrDecisionNotFound
		}
		return decisionlog.ErrAgentUnauthorized
	}
	return nil
}

type DecisionSummary struct {
	Version    string                 `json:"schema_version"`
	ID         string                 `json:"decision_id"`
	Business   string                 `json:"business"`
	Title      string                 `json:"title,omitempty"`
	Status     string                 `json:"status"`
	Date       string                 `json:"date"`
	Decider    string                 `json:"decider"`
	Owner      *decisionlog.MemberRef `json:"owner,omitempty"`
	ProposedBy *decisionlog.MemberRef `json:"proposed_by,omitempty"`
	Approval   *decisionlog.Approval  `json:"approval,omitempty"`
	CreatedAt  string                 `json:"created_at,omitempty"`
	UpdatedAt  string                 `json:"updated_at"`
}

type DecisionHistory struct {
	Decision DecisionSummary            `json:"decision"`
	SHA256   string                     `json:"sha256"`
	Chain    []string                   `json:"replacement_chain"`
	History  []decisionlog.HistoryEvent `json:"history"`
}

func (service *Service) DecisionHistory(policy Policy, actor Actor, id string) (DecisionHistory, error) {
	var result DecisionHistory
	if actor.ID != service.decisionRecipient || !decisionlog.ValidID(id) {
		return result, decisionlog.ErrDecisionNotFound
	}
	err := canonical.WithWriter(service.dataRoot, func(w *canonical.Writer) error {
		entries, err := decisionlog.List(w)
		if err != nil {
			return err
		}
		visible := make(map[string]decisionlog.Entry)
		for _, entry := range entries {
			if !agentCanSeeDecision(actor, entry.Record) {
				continue
			}
			auth, err := policy.Authorize(actor, CapabilityRead, decisionPolicyResource(entry.Record))
			if err != nil {
				return err
			}
			if auth.Allowed {
				visible[entry.ID] = entry
			}
		}
		entry, ok := visible[id]
		if !ok {
			return decisionlog.ErrDecisionNotFound
		}
		events, err := decisionlog.ReadHistory(w, id)
		if err != nil {
			return err
		}
		if visible[entry.ReplacedBy].ID == "" {
			filtered := events[:0]
			for _, event := range events {
				if event.Event != "superseded" {
					filtered = append(filtered, event)
				}
			}
			events = filtered
		}
		first := entry
		for prior := visible[first.Supersedes]; prior.ID != ""; prior = visible[first.Supersedes] {
			first = prior
		}
		chain := []string{}
		for cursor := first; cursor.ID != ""; cursor = visible[cursor.ReplacedBy] {
			chain = append(chain, cursor.ID)
		}
		result = DecisionHistory{
			Decision: DecisionSummary{
				Version: entry.Version, ID: entry.ID, Business: entry.Business, Title: entry.Title,
				Status: entry.Status, Date: entry.Date, Decider: entry.Decider, Owner: entry.Owner,
				ProposedBy: entry.ProposedBy, Approval: entry.Approval, CreatedAt: entry.CreatedAt, UpdatedAt: entry.UpdatedAt,
			},
			SHA256: entry.SHA256, Chain: chain, History: events,
		}
		return nil
	})
	return result, err
}

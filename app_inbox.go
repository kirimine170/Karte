package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
	"karte/internal/ephyoutbox"
	"karte/internal/inbox"
)

var ephyInboxSender = inbox.Sender{ID: "ephy", Type: "agent"}

func (a *App) processInbox() error {
	a.ephyReviewMu.Lock()
	defer a.ephyReviewMu.Unlock()

	store, err := ephyoutbox.NewStore(a.dataDir)
	if err != nil {
		return err
	}
	proposals, invalid, err := store.ListPending()
	if err != nil {
		return err
	}
	var failures []error
	for _, entry := range invalid {
		if err := a.auditIntake(entry.Filename, ephyContextActor, "invalid", "invalid_proposal"); err != nil {
			failures = append(failures, err)
		}
	}
	for _, proposal := range proposals {
		actor := ephyContextActor
		if sender, _ := proposal.ProposedFrontmatter["submitted_by"].(string); decisionlog.ValidID(proposal.CandidateID) && decisionlog.ValidAgent(sender) {
			actor = contextcore.Actor{Type: "tool", ID: sender}
		}
		status, code, err := a.intakeProposal(store, proposal, actor)
		if err != nil {
			failures = append(failures, fmt.Errorf("inbox proposal failed: %s", code))
		}
		if status != "" {
			if err := a.auditIntake(proposal.CandidateID, actor, status, code); err != nil {
				failures = append(failures, err)
			}
		}
	}
	return errors.Join(failures...)
}

func (a *App) auditIntake(id string, actor contextcore.Actor, status, code string) error {
	count := 0
	if status == "ok" {
		count = 1
	}
	return contextcore.RecordAudit(a.dataDir, "inbox:"+id, actor, "intake", status, count, code)
}

func (a *App) intakeProposal(store *ephyoutbox.Store, proposal ephyoutbox.Proposal, actor contextcore.Actor) (string, string, error) {
	id := proposal.CandidateID
	receipt, err := store.ReadReceipt(id)
	if err != nil {
		return "error", "receipt_read_failed", err
	}
	if receipt != nil {
		if receipt.Result == "accepted" || receipt.Result == "rejected" {
			if !decisionlog.ValidID(id) {
				if _, err := store.ReadTransaction(id); err != nil {
					return "error", "transaction_read_failed", err
				}
			}
			if err := store.MoveProposal(id, receipt.Result); err != nil {
				return "error", "archive_failed", err
			}
			if !decisionlog.ValidID(id) {
				if err := store.RemoveTransaction(id); err != nil {
					return "error", "transaction_remove_failed", err
				}
			}
		}
		return "", "", nil
	}

	if !intakeSensitivity(proposal.Sensitivity) {
		return "denied", "sensitivity_review", nil
	}
	if value, exists := proposal.ProposedFrontmatter["sensitivity"]; exists {
		text, ok := value.(string)
		if !ok || !intakeSensitivity(strings.ToLower(strings.TrimSpace(text))) {
			return "denied", "sensitivity_review", nil
		}
	}
	isDecision := decisionlog.ValidID(id)
	if isDecision && actor.Type != "tool" {
		// Imported meeting summaries still use the existing review flow.
		return "", "", nil
	}
	mode, err := inbox.SenderMode(a.dataDir, actor.ID)
	if err != nil {
		return "error", "config_failed", err
	}
	if mode == "review" {
		return "denied", "sender_review", nil
	}
	if isDecision {
		policy, err := contextcore.LoadPolicy(a.dataDir)
		if err != nil {
			return "error", "policy_load_failed", err
		}
		if contextcore.CheckAgentDecisionProposal(policy, actor, proposal.Placement.Project) != nil {
			return "denied", "decision_propose_denied", nil
		}
		if _, err := a.reviewDecisionProposal(proposal); err != nil {
			return "denied", "decision_review_denied", nil
		}
		if err := a.auditIntake(id, actor, "allowed", "intake_started"); err != nil {
			return "error", "audit_failed", err
		}
		var messagePath string
		_, err = decisionlog.FinishReview(a.dataDir, id, decisionlog.ReviewOptions{
			Authorize: func(record decisionlog.Record) error {
				if record.Status != decisionlog.Open || record.Visibility != decisionlog.Private ||
					(len(record.VisibilityTags) != 0 && !slices.Equal(record.VisibilityTags, []string{decisionlog.Private})) {
					return fmt.Errorf("automatic decision must remain private")
				}
				return a.authorizeDecision(record, contextcore.CapabilityReview)
			},
			Edit: func(record decisionlog.Record) (decisionlog.Record, error) { return record, nil },
			BeforeReceipt: func(w *canonical.Writer, proposal ephyoutbox.Proposal, receipt ephyoutbox.Receipt) error {
				var err error
				_, messagePath, _, err = inbox.Receive(w, proposal, inbox.Sender{ID: actor.ID, Type: "bot"}, &receipt)
				return err
			},
			WriteReceipt:  a.writeEphyReceipt,
			AcceptMessage: "決定ログに記録しました",
		})
		if messagePath != "" {
			a.emitEvent("file-changed", messagePath)
		}
		if err != nil {
			return "error", "decision_intake_failed", err
		}
		return "ok", "decision_filed", nil
	}

	if _, _, err := a.authorizeEphyProposal(proposal, proposal.ProposedFrontmatter, "intake"); err != nil {
		return "denied", "proposal_policy_denied", nil
	}
	transaction, err := store.ReadTransaction(id)
	if err != nil {
		return "error", "transaction_read_failed", err
	}
	if transaction != nil && !transaction.Auto {
		return "denied", "review_in_progress", nil
	}
	if transaction != nil || clearPlacement(proposal) {
		receipt, err := a.acceptEphyDocument(id, nil, proposal.ProposedBody, true)
		if err != nil {
			return "error", "filing_failed", err
		}
		if receipt.Result != "accepted" {
			return "conflict", "filing_conflict", nil
		}
		return "ok", "document_filed", nil
	}

	var itemID, path, digest string
	err = canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error {
		var err error
		itemID, path, digest, err = inbox.Receive(w, proposal, ephyInboxSender, nil)
		return err
	})
	if err != nil {
		return "error", "message_save_failed", err
	}
	a.emitEvent("file-changed", path)
	docID := "incoming-" + itemID
	accepted := ephyoutbox.Receipt{
		SchemaVersion: ephyoutbox.SchemaVersion, CandidateID: id, Result: "accepted",
		DocID: &docID, RelativePath: &path, ResultingSHA256: &digest,
		ProcessedAt: time.Now().UTC().Format(time.RFC3339Nano), Message: optionalString("受信箱に入れました"),
	}
	if err := a.writeEphyReceipt(store, accepted); err != nil {
		return "error", "receipt_write_failed", err
	}
	if err := store.MoveProposal(id, accepted.Result); err != nil {
		return "error", "archive_failed", err
	}
	return "ok", "message_received", nil
}

func intakeSensitivity(value string) bool {
	return value == "public" || value == "internal"
}

func clearPlacement(proposal ephyoutbox.Proposal) bool {
	hint := proposal.Placement
	return proposal.Operation == "create" && !hint.ConsultationRequired && hint.Confidence != nil && *hint.Confidence >= 0.8 &&
		!slices.ContainsFunc(hint.Candidates, func(candidate ephyoutbox.PlacementCandidate) bool {
			return candidate.Project != hint.Project || candidate.Kind != hint.Kind
		})
}

func (a *App) ListInbox() ([]inbox.Item, error) {
	return (inbox.Store{Root: a.dataDir}).List()
}

func (a *App) ListInboxTrash() ([]inbox.Item, error) {
	return (inbox.Store{Root: a.dataDir}).ListTrash()
}

func (a *App) ReadInboxItem(id string) (inbox.Item, error) {
	return (inbox.Store{Root: a.dataDir}).Read(id)
}

func (a *App) MarkInboxRead(id string, read bool) error {
	return (inbox.Store{Root: a.dataDir}).SetRead(id, read)
}

func (a *App) TrashInboxItem(id string) error {
	return (inbox.Store{Root: a.dataDir}).SetTrashed(id, true)
}

func (a *App) RestoreInboxItem(id string) error {
	return (inbox.Store{Root: a.dataDir}).SetTrashed(id, false)
}

func (a *App) ReturnToInbox(id string) error {
	a.ephyReviewMu.Lock()
	defer a.ephyReviewMu.Unlock()

	path, err := (inbox.Store{Root: a.dataDir}).Return(id, func(w *canonical.Writer, path string) error {
		if !decisionlog.IsPath(path) {
			return nil
		}
		decisionID := strings.TrimSuffix(filepath.Base(path), ".md")
		entries, err := decisionlog.List(w)
		if err != nil {
			return err
		}
		for _, entry := range entries {
			if entry.Supersedes == decisionID || (entry.ID == decisionID && entry.Supersedes != "") {
				return canonical.ErrConflict
			}
		}
		return nil
	})
	if err != nil {
		return err
	}
	if path == "" || decisionlog.IsPath(path) {
		return nil
	}
	if a.vcs != nil {
		if err := a.vcs.CommitFile(path, "Return document to inbox"); err != nil {
			a.logError("Failed to commit inbox return")
		}
	}
	if err := a.BuildSite(); err != nil {
		return err
	}
	a.emitEvent("file-changed", path)
	return nil
}

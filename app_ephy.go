package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
	"karte/internal/ephyoutbox"
	fm "karte/internal/frontmatter"
	"karte/internal/inbox"

	"gopkg.in/yaml.v3"
)

type ephyResolvedProposal struct {
	Decision        ephyoutbox.PlacementDecision
	CurrentContent  string
	CurrentSHA256   *string
	ProposedContent string
	Warnings        []string
}

// ListEphyProposals derives Karte-owned create paths without mutating canonical content.
func (a *App) ListEphyProposals() (*ephyoutbox.Inbox, error) {
	store, err := ephyoutbox.NewStore(a.dataDir)
	if err != nil {
		return nil, err
	}
	proposals, proposalErrors, err := store.ListPending()
	if err != nil {
		return nil, err
	}
	inbox := &ephyoutbox.Inbox{Proposals: []ephyoutbox.ProposalReview{}, Errors: proposalErrors}
	for _, proposal := range proposals {
		if receipt, receiptErr := store.ReadReceipt(proposal.CandidateID); receiptErr != nil {
			inbox.Errors = append(inbox.Errors, ephyProposalError(proposal, "receipt_read_failed", "existing receipt could not be read"))
			continue
		} else if receipt != nil {
			inbox.Errors = append(inbox.Errors, ephyProposalError(proposal, "processed_"+receipt.Result, "proposal already has a final receipt"))
			continue
		}
		if !decisionlog.ValidID(proposal.CandidateID) {
			if _, _, policyErr := a.authorizeEphyProposal(proposal, nil, "list"); policyErr != nil {
				inbox.Errors = append(inbox.Errors, ephyProposalError(proposal, "proposal_policy_denied", "proposal is not available under the active Personal Context policy"))
				continue
			}
		}
		resolved, resolveErr := a.resolveEphyProposal(proposal)
		if resolveErr != nil {
			inbox.Errors = append(inbox.Errors, ephyProposalError(proposal, "proposal_not_reviewable", resolveErr.Error()))
			continue
		}
		inbox.Proposals = append(inbox.Proposals, ephyoutbox.ProposalReview{
			Proposal: proposal, CurrentContent: resolved.CurrentContent, ProposedContent: resolved.ProposedContent,
			Diff: buildEphyProposalDiff(resolved.CurrentContent, resolved.ProposedContent), CurrentSHA256: resolved.CurrentSHA256,
			ResolvedDocID: resolved.Decision.DocID, ResolvedRelativePath: resolved.Decision.RelativePath,
			RoutingReason: resolved.Decision.Reason, PlacementAlternatives: resolved.Decision.Alternatives,
			ContentWarnings: resolved.Warnings,
		})
	}
	return inbox, nil
}

func ephyProposalError(proposal ephyoutbox.Proposal, code, message string) ephyoutbox.ProposalError {
	return ephyoutbox.ProposalError{Filename: proposal.CandidateID + ".json", CandidateID: proposal.CandidateID, Code: code, Message: message}
}

func (a *App) resolveEphyProposal(proposal ephyoutbox.Proposal) (*ephyResolvedProposal, error) {
	if decisionlog.ValidID(proposal.CandidateID) {
		return a.reviewDecisionProposal(proposal)
	}
	if err := proposal.RequirePublishable(); err != nil {
		return nil, err
	}
	docID := ""
	if proposal.Operation == "create" {
		var err error
		docID, err = ephyoutbox.DeriveCreateDocID(proposal.CandidateID)
		if err != nil {
			return nil, err
		}
	} else if proposal.TargetDocID != nil {
		docID = *proposal.TargetDocID
	}
	decision, err := ephyoutbox.ResolvePlacement(a.dataDir, proposal, docID)
	if err != nil {
		return nil, err
	}
	absPath, ok := a.resolveContentPath(decision.RelativePath)
	if !ok {
		return nil, fmt.Errorf("resolved target path escapes canonical content")
	}
	resolved := &ephyResolvedProposal{Decision: decision, Warnings: []string{}}
	current, readErr := os.ReadFile(absPath)
	if readErr == nil {
		resolved.CurrentContent = string(current)
		digest := ephyoutbox.SHA256Bytes(current)
		resolved.CurrentSHA256 = &digest
	} else if !os.IsNotExist(readErr) {
		return nil, fmt.Errorf("target document could not be read")
	}
	if proposal.Operation == "create" {
		frontmatter := cloneStringMap(proposal.ProposedFrontmatter)
		frontmatter["doc_id"] = docID
		frontmatter["project"] = proposal.Placement.Project
		frontmatter["kind"] = proposal.Placement.Kind
		setExperimentProvenance(frontmatter, proposal, docID)
		frontmatter["sensitivity"] = proposal.Sensitivity
		resolved.ProposedContent, err = renderEphyProposalContent(frontmatter, proposal.ProposedBody)
		return resolved, err
	}
	if readErr != nil {
		return nil, fmt.Errorf("append target is missing")
	}
	frontmatter, body, parseErr := parseEphyCanonicalContent(resolved.CurrentContent)
	if parseErr != nil {
		return nil, parseErr
	}
	if err := validateEphyAppendTarget(proposal, frontmatter); err != nil {
		return nil, err
	}
	if _, ok := frontmatter["project"]; !ok {
		resolved.Warnings = append(resolved.Warnings, "Canonical frontmatter has no project field.")
	}
	if _, ok := frontmatter["kind"]; !ok {
		resolved.Warnings = append(resolved.Warnings, "Canonical frontmatter has no kind field.")
	}
	resolved.ProposedContent, err = buildEphyAppendContent(frontmatter, body, proposal.ProposedFrontmatter, proposal.ProposedBody, docID, proposal.Placement.Project, proposal.Placement.Kind)
	return resolved, err
}

// AcceptEphyProposal persists reviewed content and then writes a receipt.
// For append，editedBody is a fragment and editedFrontmatter is a patch.
func (a *App) AcceptEphyProposal(candidateID string, editedFrontmatter map[string]any, editedBody string) (*ephyoutbox.Receipt, error) {
	a.ephyReviewMu.Lock()
	defer a.ephyReviewMu.Unlock()
	if decisionlog.ValidID(candidateID) {
		return a.finishDecisionReview(candidateID, editedBody, false, "")
	}
	return a.acceptEphyDocument(candidateID, editedFrontmatter, editedBody, false)
}

func (a *App) acceptEphyDocument(candidateID string, editedFrontmatter map[string]any, editedBody string, auto bool) (*ephyoutbox.Receipt, error) {
	store, err := ephyoutbox.NewStore(a.dataDir)
	if err != nil {
		return nil, err
	}
	if existing, readErr := store.ReadReceipt(candidateID); readErr != nil {
		return nil, readErr
	} else if existing != nil {
		// Validate recovery artifacts before archiving anything. An exact receipt
		// must not authorize a differently cased or mismatched transaction.
		if _, transactionErr := store.ReadTransaction(candidateID); transactionErr != nil {
			return nil, transactionErr
		}
		if moveErr := store.MoveProposal(candidateID, existing.Result); moveErr != nil {
			return nil, moveErr
		}
		if removeErr := store.RemoveTransaction(candidateID); removeErr != nil {
			return nil, removeErr
		}
		return existing, nil
	}
	proposal, err := store.ReadPending(candidateID)
	if err != nil {
		return nil, err
	}
	if err := proposal.RequirePublishable(); err != nil {
		return nil, err
	}
	transaction, err := store.ReadTransaction(candidateID)
	if err != nil {
		return nil, err
	}
	if transaction != nil && transaction.Auto {
		auto, editedFrontmatter, editedBody = true, nil, proposal.ProposedBody
	}
	if _, _, policyErr := a.authorizeEphyProposal(proposal, editedFrontmatter, "accept"); policyErr != nil {
		return nil, fmt.Errorf("proposal is not available under the active Personal Context policy")
	}
	if transaction != nil && transaction.State == "saved" && transaction.ResultingSHA256 != nil {
		return a.finishSavedEphyTransaction(store, transaction, proposal)
	}
	docID := ""
	if proposal.Operation == "create" {
		docID, err = ephyoutbox.DeriveCreateDocID(proposal.CandidateID)
	} else if proposal.TargetDocID != nil {
		docID = *proposal.TargetDocID
	}
	if err != nil {
		return nil, err
	}
	decision, err := ephyoutbox.ResolvePlacement(a.dataDir, proposal, docID)
	if err != nil {
		return nil, err
	}
	if transaction != nil {
		decision.RelativePath, decision.DocID = transaction.RelativePath, transaction.DocID
	}
	absPath, ok := a.resolveContentPath(decision.RelativePath)
	if !ok {
		return a.finishEphyConflict(store, proposal.CandidateID, optionalString(docID), optionalString(decision.RelativePath), "invalid_target_path", "Target path is outside canonical content.")
	}
	if transaction != nil && transaction.State == "prepared" {
		current, recoveryErr := os.ReadFile(absPath)
		if recoveryErr == nil && string(current) == transaction.PreparedContent && fm.ExtractDocID(string(current)) == transaction.DocID {
			resultingSHA := ephyoutbox.SHA256Bytes(current)
			transaction.State = "saved"
			transaction.ResultingSHA256 = &resultingSHA
			if err := store.WriteTransaction(*transaction); err != nil {
				return nil, err
			}
			return a.finishSavedEphyTransaction(store, transaction, proposal)
		}
	}
	current, readErr := os.ReadFile(absPath)
	if proposal.Operation == "create" {
		if readErr == nil {
			return a.finishEphyConflict(store, proposal.CandidateID, &docID, &decision.RelativePath, "target_exists", "Create target already exists.")
		}
		if !os.IsNotExist(readErr) {
			return nil, fmt.Errorf("read create target: %w", readErr)
		}
	} else {
		if readErr != nil {
			return a.finishEphyConflict(store, proposal.CandidateID, proposal.TargetDocID, proposal.TargetRelativePath, "target_missing", "Append target is missing.")
		}
		currentSHA := ephyoutbox.SHA256Bytes(current)
		if proposal.BaseSHA256 == nil || currentSHA != *proposal.BaseSHA256 {
			return a.finishEphyConflict(store, proposal.CandidateID, proposal.TargetDocID, proposal.TargetRelativePath, "stale_base_sha256", "Canonical content changed after proposal creation.")
		}
		if proposal.TargetDocID == nil || fm.ExtractDocID(string(current)) != *proposal.TargetDocID {
			return a.finishEphyConflict(store, proposal.CandidateID, proposal.TargetDocID, proposal.TargetRelativePath, "target_doc_id_mismatch", "Canonical doc_id does not match the proposal target.")
		}
	}
	frontmatter := cloneStringMap(proposal.ProposedFrontmatter)
	if editedFrontmatter != nil {
		frontmatter = cloneStringMap(editedFrontmatter)
	}
	body := editedBody
	prepared := ""
	if proposal.Operation == "create" {
		frontmatter["doc_id"] = docID
		frontmatter["project"] = proposal.Placement.Project
		frontmatter["kind"] = proposal.Placement.Kind
		setExperimentProvenance(frontmatter, proposal, docID)
		if sensitivity, ok := frontmatter["sensitivity"].(string); !ok || strings.TrimSpace(sensitivity) == "" {
			frontmatter["sensitivity"] = proposal.Sensitivity
		} else {
			frontmatter["sensitivity"] = strings.ToLower(strings.TrimSpace(sensitivity))
		}
		prepared, err = renderEphyProposalContent(frontmatter, body)
	} else {
		currentFrontmatter, currentBody, parseErr := parseEphyCanonicalContent(string(current))
		if parseErr != nil {
			return nil, parseErr
		}
		if matchErr := validateEphyAppendTarget(proposal, currentFrontmatter); matchErr != nil {
			return a.finishEphyConflict(store, proposal.CandidateID, proposal.TargetDocID, proposal.TargetRelativePath, "target_content_mismatch", matchErr.Error())
		}
		prepared, err = buildEphyAppendContent(currentFrontmatter, currentBody, frontmatter, body, docID, proposal.Placement.Project, proposal.Placement.Kind)
	}
	if err != nil {
		return nil, err
	}
	if transaction == nil {
		transaction = &ephyoutbox.Transaction{
			SchemaVersion: ephyoutbox.SchemaVersion, CandidateID: proposal.CandidateID,
			RelativePath: decision.RelativePath, DocID: docID, BaseSHA256: proposal.BaseSHA256,
			PreparedContent: prepared, State: "prepared", Auto: auto, StartedAt: time.Now().UTC().Format(time.RFC3339Nano),
		}
		if err := store.WriteTransaction(*transaction); err != nil {
			return nil, err
		}
	} else if transaction.PreparedContent != prepared || transaction.RelativePath != decision.RelativePath || transaction.Auto != auto {
		return nil, fmt.Errorf("candidate transaction already exists with different reviewed content")
	}
	assets, err := a.saveExperimentFigures(proposal, decision.RelativePath, docID)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		return nil, fmt.Errorf("create canonical parent directory: %w", err)
	}
	saveFile := a.ephySaveFile
	if saveFile == nil {
		saveFile = func(path, content string) error {
			return a.saveFile(path, content, assets)
		}
	}
	if err := saveFile(decision.RelativePath, transaction.PreparedContent); err != nil {
		return nil, err
	}
	resulting, err := os.ReadFile(absPath)
	if err != nil {
		return nil, fmt.Errorf("read accepted canonical content: %w", err)
	}
	if resultingDocID := fm.ExtractDocID(string(resulting)); resultingDocID == "" || resultingDocID != transaction.DocID {
		return nil, fmt.Errorf("accepted canonical doc_id does not match reviewed transaction")
	}
	resultingSHA := ephyoutbox.SHA256Bytes(resulting)
	transaction.State = "saved"
	transaction.ResultingSHA256 = &resultingSHA
	if err := store.WriteTransaction(*transaction); err != nil {
		return nil, err
	}
	return a.finishSavedEphyTransaction(store, transaction, proposal)
}

func (a *App) RejectEphyProposal(candidateID, message string) (*ephyoutbox.Receipt, error) {
	a.ephyReviewMu.Lock()
	defer a.ephyReviewMu.Unlock()
	if decisionlog.ValidID(candidateID) {
		return a.finishDecisionReview(candidateID, "", true, message)
	}
	store, err := ephyoutbox.NewStore(a.dataDir)
	if err != nil {
		return nil, err
	}
	if existing, readErr := store.ReadReceipt(candidateID); readErr != nil {
		return nil, readErr
	} else if existing != nil {
		if moveErr := store.MoveProposal(candidateID, existing.Result); moveErr != nil {
			return nil, moveErr
		}
		return existing, nil
	}
	proposal, err := store.ReadPending(candidateID)
	if err != nil {
		return nil, err
	}
	if _, _, policyErr := a.authorizeEphyProposal(proposal, nil, "reject"); policyErr != nil {
		return nil, fmt.Errorf("proposal is not available under the active Personal Context policy")
	}
	if len(message) > 2048 {
		return nil, fmt.Errorf("rejection message is too long")
	}
	var docID *string
	var relativePath *string
	if proposal.Operation == "create" {
		derived, deriveErr := ephyoutbox.DeriveCreateDocID(proposal.CandidateID)
		if deriveErr == nil {
			if decision, placementErr := ephyoutbox.ResolvePlacement(a.dataDir, proposal, derived); placementErr == nil {
				docID, relativePath = &derived, &decision.RelativePath
			}
		}
	} else {
		docID, relativePath = proposal.TargetDocID, proposal.TargetRelativePath
	}
	receipt := ephyoutbox.Receipt{
		SchemaVersion: ephyoutbox.SchemaVersion,
		CandidateID:   proposal.CandidateID,
		Result:        "rejected",
		DocID:         docID,
		RelativePath:  relativePath,
		ProcessedAt:   time.Now().UTC().Format(time.RFC3339Nano),
		Message:       optionalString(message),
	}
	if err := a.writeEphyReceipt(store, receipt); err != nil {
		return nil, err
	}
	if err := store.MoveProposal(candidateID, "rejected"); err != nil {
		return nil, err
	}
	return &receipt, nil
}

func (a *App) finishSavedEphyTransaction(store *ephyoutbox.Store, transaction *ephyoutbox.Transaction, proposal ephyoutbox.Proposal) (*ephyoutbox.Receipt, error) {
	absPath, ok := a.resolveContentPath(transaction.RelativePath)
	if !ok {
		return nil, fmt.Errorf("saved transaction target is invalid")
	}
	current, err := os.ReadFile(absPath)
	if err != nil {
		return nil, err
	}
	currentSHA := ephyoutbox.SHA256Bytes(current)
	if transaction.ResultingSHA256 == nil || currentSHA != *transaction.ResultingSHA256 || fm.ExtractDocID(string(current)) != transaction.DocID {
		return nil, fmt.Errorf("saved transaction no longer matches canonical content")
	}
	relativePath := transaction.RelativePath
	docID := transaction.DocID
	message := "Accepted after human review."
	if transaction.Auto {
		message = "自動でファイルしました"
	}
	receipt := ephyoutbox.Receipt{
		SchemaVersion:   ephyoutbox.SchemaVersion,
		CandidateID:     transaction.CandidateID,
		Result:          "accepted",
		DocID:           &docID,
		RelativePath:    &relativePath,
		ResultingSHA256: &currentSHA,
		ProcessedAt:     time.Now().UTC().Format(time.RFC3339Nano),
		Message:         &message,
	}
	if transaction.Auto {
		var messagePath string
		if err := canonical.WithWriter(a.dataDir, func(w *canonical.Writer) error {
			var err error
			_, messagePath, _, err = inbox.Receive(w, proposal, ephyInboxSender, &receipt)
			return err
		}); err != nil {
			return nil, err
		}
		a.emitEvent("file-changed", messagePath)
	}
	if err := a.writeEphyReceipt(store, receipt); err != nil {
		return nil, err
	}
	if err := store.MoveProposal(transaction.CandidateID, "accepted"); err != nil {
		return nil, err
	}
	if err := store.RemoveTransaction(transaction.CandidateID); err != nil {
		return nil, err
	}
	return &receipt, nil
}

func (a *App) finishEphyConflict(store *ephyoutbox.Store, candidateID string, docID, relativePath *string, errorCode, message string) (*ephyoutbox.Receipt, error) {
	receipt := ephyoutbox.Receipt{
		SchemaVersion: ephyoutbox.SchemaVersion,
		CandidateID:   candidateID,
		Result:        "conflict",
		DocID:         docID,
		RelativePath:  relativePath,
		ProcessedAt:   time.Now().UTC().Format(time.RFC3339Nano),
		ErrorCode:     &errorCode,
		Message:       &message,
	}
	if err := a.writeEphyReceipt(store, receipt); err != nil {
		return nil, err
	}
	return &receipt, nil
}

func (a *App) writeEphyReceipt(store *ephyoutbox.Store, receipt ephyoutbox.Receipt) error {
	if a.ephyWriteReceipt != nil {
		return a.ephyWriteReceipt(store, receipt)
	}
	return store.WriteReceipt(receipt)
}

func renderEphyProposalContent(frontmatter map[string]any, body string) (string, error) {
	yamlBytes, err := yaml.Marshal(frontmatter)
	if err != nil {
		return "", fmt.Errorf("encode proposed frontmatter: %w", err)
	}
	return "---\n" + string(yamlBytes) + "---\n" + body, nil
}

func parseEphyCanonicalContent(content string) (map[string]any, string, error) {
	normalized := strings.ReplaceAll(content, "\r\n", "\n")
	if !strings.HasPrefix(normalized, "---\n") {
		return nil, "", fmt.Errorf("canonical Markdown requires YAML frontmatter")
	}
	remainder := strings.TrimPrefix(normalized, "---\n")
	closing := strings.Index(remainder, "\n---\n")
	if closing < 0 {
		return nil, "", fmt.Errorf("canonical Markdown frontmatter is not closed")
	}
	frontmatter := map[string]any{}
	if err := yaml.Unmarshal([]byte(remainder[:closing]), &frontmatter); err != nil {
		return nil, "", fmt.Errorf("decode canonical frontmatter: %w", err)
	}
	if len(frontmatter) == 0 {
		return nil, "", fmt.Errorf("canonical frontmatter must be a mapping")
	}
	return frontmatter, remainder[closing+len("\n---\n"):], nil
}

func validateEphyAppendTarget(proposal ephyoutbox.Proposal, frontmatter map[string]any) error {
	if proposal.TargetDocID == nil {
		return fmt.Errorf("append requires target_doc_id")
	}
	docID, ok := frontmatter["doc_id"].(string)
	if !ok || docID != *proposal.TargetDocID {
		return fmt.Errorf("canonical doc_id does not match the append target")
	}
	for key, expected := range map[string]string{"project": proposal.Placement.Project, "kind": proposal.Placement.Kind} {
		if value, exists := frontmatter[key]; exists {
			text, textOK := value.(string)
			if !textOK || text != expected {
				return fmt.Errorf("canonical %s does not match the placement hint", key)
			}
		}
	}
	canonicalSensitivity := "internal"
	if value, exists := frontmatter["sensitivity"]; exists {
		text, ok := value.(string)
		if !ok || strings.TrimSpace(text) == "" {
			return fmt.Errorf("canonical sensitivity is invalid")
		}
		canonicalSensitivity = strings.ToLower(strings.TrimSpace(text))
	}
	if proposal.Sensitivity != canonicalSensitivity {
		return fmt.Errorf("proposal sensitivity does not match the canonical document")
	}
	if value, exists := proposal.ProposedFrontmatter["sensitivity"]; exists {
		text, ok := value.(string)
		if !ok || strings.ToLower(strings.TrimSpace(text)) != canonicalSensitivity {
			return fmt.Errorf("append patch cannot change sensitivity")
		}
	}
	return nil
}

func buildEphyAppendContent(currentFrontmatter map[string]any, currentBody string, patch map[string]any, fragment, docID, project, kind string) (string, error) {
	frontmatter := cloneStringMap(currentFrontmatter)
	for key, value := range patch {
		if key == "doc_id" {
			if text, ok := value.(string); !ok || text != docID {
				return "", fmt.Errorf("append patch cannot change doc_id")
			}
		}
		if key == "project" || key == "kind" {
			expected := project
			if key == "kind" {
				expected = kind
			}
			text, ok := value.(string)
			if !ok || strings.ToLower(strings.TrimSpace(text)) != expected {
				return "", fmt.Errorf("append patch cannot move a document between project or kind directories")
			}
		}
		if key == "sensitivity" {
			currentSensitivity := "internal"
			if existing, ok := frontmatter[key].(string); ok && strings.TrimSpace(existing) != "" {
				currentSensitivity = strings.ToLower(strings.TrimSpace(existing))
			}
			text, ok := value.(string)
			if !ok || strings.ToLower(strings.TrimSpace(text)) != currentSensitivity {
				return "", fmt.Errorf("append patch cannot change sensitivity")
			}
		}
		frontmatter[key] = value
	}
	frontmatter["doc_id"] = docID
	body := strings.TrimRight(currentBody, "\r\n")
	fragment = strings.TrimSpace(fragment)
	if fragment != "" {
		if body != "" {
			body += "\n\n"
		}
		body += fragment
	}
	if body != "" {
		body += "\n"
	}
	return renderEphyProposalContent(frontmatter, body)
}

func buildEphyProposalDiff(current, proposed string) string {
	if current == proposed {
		return "No changes."
	}
	var builder strings.Builder
	builder.WriteString("--- canonical\n+++ proposal\n")
	for _, line := range strings.Split(current, "\n") {
		builder.WriteString("- ")
		builder.WriteString(line)
		builder.WriteByte('\n')
	}
	for _, line := range strings.Split(proposed, "\n") {
		builder.WriteString("+ ")
		builder.WriteString(line)
		builder.WriteByte('\n')
	}
	return builder.String()
}

func cloneStringMap(source map[string]any) map[string]any {
	clone := make(map[string]any, len(source))
	for key, value := range source {
		clone[key] = value
	}
	return clone
}

func optionalString(value string) *string {
	if strings.TrimSpace(value) == "" {
		return nil
	}
	return &value
}

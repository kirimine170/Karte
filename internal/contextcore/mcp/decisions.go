package mcp

import (
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"time"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
)

const (
	recordTool  = "karte_record_decision"
	updateTool  = "karte_update_decision"
	historyTool = "karte_decision_history"
)

func decisionTool(name, description string, readOnly bool, required []string, fields map[string]any) map[string]any {
	return map[string]any{
		"name": name, "description": description,
		"annotations": map[string]any{"readOnlyHint": readOnly, "destructiveHint": name == updateTool, "openWorldHint": false},
		"inputSchema": map[string]any{
			"type": "object", "additionalProperties": false, "required": required, "properties": fields,
		},
	}
}

func decisionTools() []map[string]any {
	text := func(max int) map[string]any {
		return map[string]any{"type": "string", "minLength": 1, "maxLength": max}
	}
	array := func(max int, items map[string]any) map[string]any {
		return map[string]any{"type": "array", "maxItems": max, "items": items}
	}
	id := map[string]any{"type": "string", "pattern": "^decision-[a-f0-9]{64}$"}
	hash := map[string]any{"type": "string", "pattern": "^[a-f0-9]{64}$"}
	source := map[string]any{
		"type": "object", "additionalProperties": false, "required": []string{"url", "sha256"},
		"properties": map[string]any{"url": map[string]any{"type": "string", "format": "uri", "pattern": "^https://"}, "sha256": hash},
	}
	fields := func() map[string]any {
		return map[string]any{
			"member": map[string]any{"type": "string", "minLength": 1, "description": "Your member ID or name. Required unless the token is linked to a member."},
			"title":  text(200), "content": text(4000), "owner": map[string]any{"type": "string", "minLength": 1},
			"status":       map[string]any{"type": "string", "enum": []string{"decided", "open"}},
			"participants": array(32, map[string]any{"type": "string", "minLength": 1}),
			"related":      array(32, text(256)), "request_id": text(128), "base_sha256": hash,
		}
	}
	record := fields()
	record["business"] = text(64)
	record["date"] = map[string]any{"type": "string", "format": "date"}
	record["status"].(map[string]any)["default"] = "decided"
	record["sources"] = map[string]any{"type": "array", "minItems": 1, "maxItems": 64, "items": source}
	record["supersedes"] = id
	create := decisionTool(recordTool, "Record a decision immediately.", false,
		[]string{"business", "title", "content", "date", "sources"}, record)
	create["inputSchema"].(map[string]any)["dependentRequired"] = map[string][]string{"supersedes": {"base_sha256"}, "base_sha256": {"supersedes"}}
	update := fields()
	update["decision_id"] = id
	update["action"] = map[string]any{"type": "string", "enum": []string{"edit", "withdraw"}}
	update["add_sources"] = array(64, source)
	return []map[string]any{
		create,
		decisionTool(updateTool, "Edit or withdraw a decision at the specified file SHA-256.", false,
			[]string{"decision_id", "base_sha256", "action"}, update),
		decisionTool(historyTool, "Read a visible decision's history and current file SHA-256.", true,
			[]string{"decision_id"}, map[string]any{"decision_id": id}),
	}
}

type toolError struct {
	Status string `json:"status,omitempty"`
	Code   string `json:"code"`
	SHA256 string `json:"sha256,omitempty"`
}

func (err *toolError) Error() string { return err.Code }

func (s *Server) decisionCall(name string, raw json.RawMessage) (any, error) {
	var record decisionlog.RecordInput
	var update decisionlog.UpdateInput
	var history struct {
		ID string `json:"decision_id"`
	}
	var input any
	operation, capability := "history", contextcore.CapabilityRead
	switch name {
	case recordTool:
		operation, capability, input = "record", contextcore.CapabilityRecord, &record
	case updateTool:
		operation, capability, input = "update", contextcore.CapabilityRecord, &update
	default:
		input = &history
	}
	correlation := newRequestID()
	if err := decodeDecisionArgs(raw, input); err != nil {
		return nil, s.rejectInvalidArguments(correlation, operation, err)
	}
	if name == historyTool && !decisionlog.ValidID(history.ID) {
		return nil, s.rejectInvalidArguments(correlation, operation, errors.New("invalid decision ID"))
	}
	scope, policy, err := s.currentScope()
	if err != nil {
		actor := contextcore.Actor{Type: "tool", ID: s.scope.Actor}
		return nil, errors.Join(err, contextcore.RecordAudit(s.dataRoot, correlation, actor, operation, "error", 0, "policy_reload_failed"))
	}
	actor := contextcore.Actor{Type: "tool", ID: scope.Actor}
	var payload any
	grant, _ := policy.ActorGrant(scope.Actor)
	if !slices.Contains(grant.Capabilities, capability) {
		err = decisionlog.ErrAgentUnauthorized
		if name == historyTool {
			err = decisionlog.ErrDecisionNotFound
		}
	} else if name == historyTool {
		payload, err = s.service.DecisionHistory(policy, actor, history.ID)
	} else {
		err = canonical.WithWriter(s.dataRoot, func(w *canonical.Writer) error {
			authorize := func(record decisionlog.Record, existing bool) error {
				return contextcore.CheckAgentDecisionWrite(policy, actor, record, existing)
			}
			var err error
			if name == recordTool {
				payload, err = decisionlog.RecordDecision(w, record, actor.ID, time.Now(), authorize)
			} else {
				payload, err = decisionlog.UpdateDecision(w, update, actor.ID, time.Now(), authorize)
			}
			return err
		})
	}
	status, code, count := "ok", "", 1
	if err != nil {
		status, code, count = "error", "decision_failed", 0
		var conflict *decisionlog.Conflict
		switch {
		case errors.As(err, &conflict):
			status, code = "conflict", "conflict"
			err = &toolError{Code: code, SHA256: conflict.SHA256}
		case errors.Is(err, decisionlog.ErrDecisionNotFound):
			status, code = "denied", "not_found"
			err = &toolError{Code: code}
		case errors.Is(err, decisionlog.ErrMemberMismatch):
			status, code = "denied", "member_mismatch"
			err = &toolError{Code: code}
		case errors.Is(err, decisionlog.ErrAgentUnauthorized):
			status, code = "denied", "unauthorized"
			err = &toolError{Code: code}
		}
	}
	if auditErr := contextcore.RecordAudit(s.dataRoot, correlation, actor, operation, status, count, code); auditErr != nil {
		return nil, errors.Join(err, auditErr)
	}
	return payload, err
}

func decodeDecisionArgs(raw json.RawMessage, out any) error {
	if err := decodeArguments(raw, out); err != nil {
		return errors.New("invalid decision tool arguments")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return errors.New("decision tool arguments must be an object")
	}
	for _, value := range fields {
		if string(value) == "null" {
			return fmt.Errorf("decision tool arguments cannot be null")
		}
	}
	return nil
}

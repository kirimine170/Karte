package mcp

import (
	"encoding/json"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
	"karte/internal/ephyoutbox"
	fm "karte/internal/frontmatter"
)

func TestNamedAgentMCP(t *testing.T) {
	root, sharedTokens, policy := decisionFixture(t)
	const named = "agent:grok:test_bot"
	const other = "agent:grok:other_bot"
	grant := policy.Actors[decisionlog.AgentGrok]
	grant.Projects = append(grant.Projects, "agents")
	grant.Capabilities = append(grant.Capabilities, contextcore.CapabilityWrite, contextcore.CapabilityPropose)
	policy.Actors[decisionlog.AgentGrok] = grant
	writeSharedPolicy(t, root, policy)

	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		registry, err := decisionlog.LoadMembers(w)
		if err != nil {
			return err
		}
		registry.Members[0].Agents = []string{named}
		data, err := json.Marshal(registry)
		if err != nil {
			return err
		}
		return w.Write(decisionlog.MembersPath, data, 0600)
	}); err != nil {
		t.Fatal(err)
	}
	issue := func(id string) string {
		t.Helper()
		token, err := decisionlog.IssueAgentToken(root, id)
		if err != nil {
			t.Fatal(err)
		}
		return token
	}
	token, otherToken := issue(named), issue(other)
	handler := agentHTTPHandlerWithContext(root, true)
	call := func(tool string, args any) decisionReply {
		t.Helper()
		return decisionRequest(t, handler, token, tool, args)
	}
	mismatch := func(tool string, args any) {
		t.Helper()
		if err := decisionResult[toolError](t, call(tool, args), true); err.Code != "member_mismatch" {
			t.Fatalf("%s returned %q", tool, err.Code)
		}
	}
	history := func(token, id string) contextcore.DecisionHistory {
		t.Helper()
		return decisionResult[contextcore.DecisionHistory](t,
			decisionRequest(t, handler, token, historyTool, map[string]string{"decision_id": id}), false)
	}

	create := newDecisionArgs("合成Botの決定")
	create["member"] = ""
	mismatch(recordTool, create)
	create["member"] = "TEST0002"
	mismatch(recordTool, create)
	create["member"] = "teikoku:KT-9001"
	first := decisionResult[decisionlog.WriteResult](t, call(recordTool, create), false)
	if first.Member.ID != "TEST0001" {
		t.Fatalf("wrong member for the business: %+v", first.Member)
	}
	update := map[string]string{"decision_id": first.ID, "base_sha256": first.SHA256, "action": "edit", "title": "合成Botの編集"}
	update["member"] = "unknown"
	mismatch(updateTool, update)
	delete(update, "member")
	decisionResult[decisionlog.WriteResult](t, call(updateTool, update), false)
	for _, event := range history(token, first.ID).History {
		if event.Actor != named || event.Attribution != decisionlog.Verified || event.Member == nil || event.Member.ID != "TEST0001" {
			t.Fatalf("incorrect history attribution: %+v", event)
		}
	}

	report := reportArgs()
	report["member"] = "TEST0002"
	mismatch(reportTool, report)
	delete(report, "member")
	written := decisionResult[reportResult](t, call(reportTool, report), false)
	raw, err := os.ReadFile(filepath.Join(root, written.Path))
	if err != nil {
		t.Fatal(err)
	}
	header, _ := fm.ParseFrontMatter(string(raw))
	if header == nil || header.Raw["actor"] != named || header.Raw["self_declared"] != false || header.Raw["author_id"] != "KT-9001" {
		t.Fatal("report was not attributed to the linked member")
	}

	proposal := handoffProposal("合成Botの提案")
	unknown := "unknown"
	proposal.Member = &unknown
	mismatch("karte_propose_decision", proposal)
	proposal.Member = nil
	decisionResult[map[string]bool](t, call("karte_propose_decision", proposal), false)
	outbox, err := ephyoutbox.NewStore(root)
	if err != nil {
		t.Fatal(err)
	}
	pending, invalid, err := outbox.ListPending()
	if err != nil || len(invalid) != 0 || len(pending) != 1 || pending[0].ProposedFrontmatter["submitted_by"] != named {
		t.Fatalf("expected a proposal attributed to the named agent: %v", err)
	}
	id := pending[0].CandidateID
	// Sharing with a named agent publishes to the whole group.
	if _, err := contextcore.AcceptPendingDecision(root, id, named); err != nil {
		t.Fatal(err)
	}
	for _, reader := range []string{token, otherToken, sharedTokens[decisionlog.AgentGrok]} {
		got := history(reader, id)
		if len(got.History) != 1 || got.History[0].Actor != named || got.History[0].Attribution != decisionlog.Verified {
			t.Fatalf("incorrect accepted proposal history: %+v", got)
		}
		read := decisionResult[ReadOutput](t, decisionRequest(t, handler, reader, "karte_read", map[string]string{"doc_id": id}), false)
		if read.Document == nil {
			t.Fatal("group recipient could not read the decision")
		}
	}
	denied := decisionResult[ReadOutput](t, decisionRequest(t, handler, sharedTokens[decisionlog.AgentChatGPT],
		"karte_read", map[string]string{"doc_id": id}), false)
	if denied.Document != nil {
		t.Fatal("another group could read the decision")
	}

	for _, fixture := range []struct{ actor, token string }{
		{other, otherToken}, {decisionlog.AgentGrok, sharedTokens[decisionlog.AgentGrok]},
	} {
		create["title"], create["member"] = "合成の自己申告 "+fixture.actor, "TEST0002"
		result := decisionResult[decisionlog.WriteResult](t, decisionRequest(t, handler, fixture.token, recordTool, create), false)
		events := history(fixture.token, result.ID).History
		if len(events) != 1 || events[0].Actor != fixture.actor || events[0].Attribution != decisionlog.SelfDeclared ||
			result.Member.ID != "TEST0002" {
			t.Fatalf("self-declared attribution changed: %+v", events)
		}
	}

	legacy := handoffProposal("名簿に登録していない合成Botの提案")
	decisionResult[map[string]bool](t, decisionRequest(t, handler, otherToken, "karte_propose_decision", legacy), false)
	pending, _, err = outbox.ListPending()
	if err != nil || len(pending) != 1 {
		t.Fatalf("expected one legacy proposal: %v", err)
	}
	legacyID := pending[0].CandidateID
	if _, err := contextcore.AcceptPendingDecision(root, legacyID, decisionlog.AgentGrok); err != nil {
		t.Fatal(err)
	}
	legacyEvents := history(otherToken, legacyID).History
	if len(legacyEvents) != 1 || legacyEvents[0].Actor != other || legacyEvents[0].Attribution != decisionlog.SelfDeclared {
		t.Fatalf("unlinked agent was not recorded in proposal history: %+v", legacyEvents)
	}

	// A dedicated policy replaces the group grant, including discovery and read.
	policy.Actors[named] = contextcore.ActorPolicy{
		Projects: []string{"agents"}, SensitivityCeiling: "internal", Capabilities: []contextcore.Capability{contextcore.CapabilityRead},
	}
	writeSharedPolicy(t, root, policy)
	list := sharedCall(t, handler, token, "tools/list", nil)
	if list.Code != http.StatusOK || strings.Contains(list.Body.String(), recordTool) {
		t.Fatal("dedicated policy did not replace inherited discovery permissions")
	}
	denied = decisionResult[ReadOutput](t, call("karte_read", map[string]string{"doc_id": id}), false)
	if denied.Document != nil {
		t.Fatal("dedicated policy did not restrict group visibility")
	}
	if err := checkSharedAgentPolicy(root); err != nil {
		t.Fatal(err)
	}

	var audited bool
	files, err := filepath.Glob(filepath.Join(root, ".mdsys", "context", "v1", "audit", "*.json"))
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range files {
		data, err := os.ReadFile(file)
		var event contextcore.AuditEvent
		if err != nil || json.Unmarshal(data, &event) != nil {
			t.Fatalf("invalid audit file: %v", err)
		}
		if event.Operation == "record" && event.Status == "ok" && event.ActorID == named &&
			event.ActorIDSHA256 == canonical.Hash([]byte(named)) {
			audited = true
		}
		if strings.Contains(string(data), token) {
			t.Fatal("plaintext token was saved in audit")
		}
	}
	if !audited {
		t.Fatal("named actor was missing from audit")
	}
}

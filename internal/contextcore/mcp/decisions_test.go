package mcp

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
)

func decisionFixture(t *testing.T) (string, map[string]string, contextcore.Policy) {
	t.Helper()
	root := t.TempDir()
	actors := map[string][]contextcore.Capability{
		decisionlog.AgentGrok:    {contextcore.CapabilityRead, contextcore.CapabilitySearch, contextcore.CapabilityRecord},
		decisionlog.AgentMuse:    {contextcore.CapabilityRecord},
		decisionlog.AgentChatGPT: {contextcore.CapabilityRead},
	}
	policy := contextcore.DefaultPolicy()
	tokens := make(map[string]string)
	for actor, caps := range actors {
		policy.Actors[actor] = contextcore.ActorPolicy{
			Projects: []string{"karte", "overall"}, SensitivityCeiling: "internal", Capabilities: caps,
		}
		token, err := decisionlog.IssueAgentToken(root, actor)
		if err != nil {
			t.Fatal(err)
		}
		tokens[actor] = token
	}
	writeSharedPolicy(t, root, policy)
	registry, err := os.ReadFile(filepath.Join("..", "..", "..", "schemas", "decision-log", "v0.2", "fixtures", "valid-members.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		if err := decisionlog.InitializeSettings(w); err != nil {
			return err
		}
		return w.Write(decisionlog.MembersPath, registry, 0600)
	}); err != nil {
		t.Fatal(err)
	}
	return root, tokens, policy
}

func newDecisionArgs(title string) map[string]any {
	return map[string]any{
		"member": "secretary", "business": "karte", "title": title, "content": "決定ログの合成本文",
		"date": "2026-11-12", "sources": []decisionlog.Source{{URL: "https://example.invalid/test", SHA256: strings.Repeat("a", 64)}},
	}
}

type decisionReply struct {
	IsError bool
	Text    string
}

func decisionRequest(t *testing.T, handler http.Handler, token, tool string, input any) decisionReply {
	t.Helper()
	got := sharedCall(t, handler, token, "tools/call", map[string]any{"name": tool, "arguments": input})
	var response struct {
		Result struct {
			Content []struct{ Text string }
			IsError bool
		}
	}
	if got.Code != http.StatusOK || json.Unmarshal(got.Body.Bytes(), &response) != nil || len(response.Result.Content) != 1 {
		t.Fatalf("unexpected tool response %d %s", got.Code, got.Body.String())
	}
	return decisionReply{response.Result.IsError, response.Result.Content[0].Text}
}

func decisionResult[T any](t *testing.T, reply decisionReply, wantError bool) T {
	t.Helper()
	var result T
	if reply.IsError != wantError {
		t.Fatalf("unexpected tool status: %+v", reply)
	}
	if err := json.Unmarshal([]byte(reply.Text), &result); err != nil {
		t.Fatalf("invalid tool response: %v (%q)", err, reply.Text)
	}
	return result
}

func TestDecisionV02MCPFlow(t *testing.T) {
	for _, shared := range []bool{false, true} {
		name := "decisions"
		if shared {
			name = "shared"
		}
		t.Run(name, func(t *testing.T) {
			root, tokens, policy := decisionFixture(t)
			grok := tokens[decisionlog.AgentGrok]
			handler := agentHTTPHandlerWithContext(root, shared)
			call := func(tool string, input any) decisionReply {
				t.Helper()
				return decisionRequest(t, handler, grok, tool, input)
			}
			for _, actor := range []string{decisionlog.AgentGrok, decisionlog.AgentMuse, decisionlog.AgentChatGPT} {
				list := sharedCall(t, handler, tokens[actor], "tools/list", nil).Body.String()
				if strings.Contains(list, recordTool) != (actor != decisionlog.AgentChatGPT) ||
					strings.Contains(list, updateTool) != (actor != decisionlog.AgentChatGPT) ||
					strings.Contains(list, historyTool) != (actor != decisionlog.AgentMuse) || strings.Contains(list, "karte_approve_decision") {
					t.Errorf("unexpected discovery grant for %s: %s", actor, list)
				}
			}
			args := newDecisionArgs("合成の決定")
			args["request_id"] = "test-create"
			first := decisionResult[decisionlog.WriteResult](t, call(recordTool, args), false)
			if first.Status != decisionlog.Decided || first.Member.ID != "TEST0001" || len(first.Flags) != 0 || !decisionlog.ValidID(first.ID) {
				t.Fatalf("unexpected write result: %+v", first)
			}
			raw, err := os.ReadFile(filepath.Join(root, decisionlog.Path(first.ID)))
			if err != nil || canonical.Hash(raw) != first.SHA256 {
				t.Fatalf("reported hash differs from the file: %v", err)
			}
			repeated := decisionResult[decisionlog.WriteResult](t, call(recordTool, args), false)
			if !reflect.DeepEqual(repeated, first) {
				t.Fatalf("repeated request changed result: %+v", repeated)
			}
			changed := maps.Clone(args)
			changed["content"] = "別の合成本文"
			if conflict := decisionResult[decisionToolError](t, call(recordTool, changed), true); conflict.Code != "conflict" {
				t.Fatalf("changed retry accepted: %+v", conflict)
			}
			found := decisionResult[SearchOutput](t, call("karte_search", map[string]any{
				"query": "合成の決定", "tags": []string{"approval:unapproved", "member:employee:TEST0001"},
			}), false)
			read := decisionResult[ReadOutput](t, call("karte_read", map[string]any{"doc_id": first.ID}), false)
			if len(found.Results) != 1 || read.Document == nil || found.Results[0].Title != args["title"] ||
				!strings.Contains(read.Document.Body, "担当　テスト秘書\n提案者　テスト秘書\n承認　unapproved") ||
				found.Results[0].Body != read.Document.Body {
				t.Fatalf("record was not presented consistently: %+v, %+v", found, read)
			}

			if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
				authorize, err := contextcore.LocalDecisionReview(policy)
				if err != nil {
					return err
				}
				_, err = decisionlog.ReviewDecision(w, first.ID, "approved", "", "", time.Now(), authorize)
				return err
			}); err != nil {
				t.Fatal(err)
			}
			history := decisionResult[contextcore.DecisionHistory](t, call(historyTool, map[string]any{"decision_id": first.ID}), false)
			if history.Decision.Approval.State != decisionlog.Approved || history.SHA256 == first.SHA256 || len(history.History) != 2 {
				t.Fatalf("approval did not update history: %+v", history)
			}
			edit := map[string]any{
				"decision_id": first.ID, "base_sha256": first.SHA256, "member": " 未登録のテスト Bot ", "action": "edit",
				"title": "編集後の合成の決定", "participants": []string{"TEST0001"}, "request_id": "test-edit",
			}
			if conflict := decisionResult[decisionToolError](t, call(updateTool, edit), true); conflict.Code != "conflict" || conflict.SHA256 != history.SHA256 {
				t.Fatalf("stale update returned %+v", conflict)
			}
			edit["base_sha256"] = history.SHA256
			edited := decisionResult[decisionlog.WriteResult](t, call(updateTool, edit), false)
			if edited.ID != first.ID || edited.Member.Name != "未登録のテスト Bot" || !slices.Equal(edited.Flags,
				[]string{"unknown_member", "other_owner", "overrode_approved"}) {
				t.Fatalf("unexpected edit result: %+v", edited)
			}
			if retry := decisionResult[decisionlog.WriteResult](t, call(updateTool, edit), false); !reflect.DeepEqual(retry, edited) {
				t.Fatalf("update replay changed result: %+v", retry)
			}
			after := decisionResult[contextcore.DecisionHistory](t, call(historyTool, map[string]any{"decision_id": first.ID}), false)
			if after.Decision.Approval.State != decisionlog.Unapproved || after.Decision.Owner.ID != "TEST0001" ||
				after.Decision.ProposedBy.ID != "TEST0001" || after.History[2].RequestID != "test-edit" {
				t.Fatalf("edit changed attribution or kept approval: %+v", after)
			}

			replace := newDecisionArgs("置換の合成の決定")
			replace["member"], replace["supersedes"], replace["base_sha256"] = "TEST0002", first.ID, first.SHA256
			if conflict := decisionResult[decisionToolError](t, call(recordTool, replace), true); conflict.Code != "conflict" || conflict.SHA256 != edited.SHA256 {
				t.Fatalf("stale replacement returned %+v", conflict)
			}
			replace["base_sha256"], replace["request_id"] = edited.SHA256, "test-replace"
			next := decisionResult[decisionlog.WriteResult](t, call(recordTool, replace), false)
			if !slices.Contains(next.Flags, "other_owner") {
				t.Fatalf("replacement by other owner lost flag: %+v", next)
			}
			if replay := decisionResult[decisionlog.WriteResult](t, call(recordTool, replace), false); !reflect.DeepEqual(replay, next) {
				t.Fatalf("replacement retry failed: %+v", replay)
			}
			old := decisionResult[contextcore.DecisionHistory](t, call(historyTool, map[string]any{"decision_id": first.ID}), false)
			newHistory := decisionResult[contextcore.DecisionHistory](t, call(historyTool, map[string]any{"decision_id": next.ID}), false)
			if old.Decision.Status != decisionlog.Superseded || old.SHA256 != edited.SHA256 ||
				len(old.History) != 4 || old.History[3].Event != "superseded" || old.History[3].After != edited.SHA256 ||
				!slices.Equal(old.Chain, []string{first.ID, next.ID}) || !slices.Equal(newHistory.Chain, old.Chain) {
				t.Fatalf("incorrect replacement history: %+v, %+v", old, newHistory)
			}
			withdraw := map[string]any{"decision_id": first.ID, "base_sha256": edited.SHA256, "member": "TEST0001", "action": "withdraw"}
			if conflict := decisionResult[decisionToolError](t, call(updateTool, withdraw), true); conflict.Code != "conflict" {
				t.Fatalf("changed superseded decision: %+v", conflict)
			}
			withdraw["decision_id"], withdraw["base_sha256"] = next.ID, next.SHA256
			if withdrawn := decisionResult[decisionlog.WriteResult](t, call(updateTool, withdraw), false); withdrawn.Status != decisionlog.Withdrawn {
				t.Fatalf("active decision not withdrawn: %+v", withdrawn)
			}

			restricted := newDecisionArgs("HSAPとESSENの合成試験")
			restricted["member"] = "未登録のテスト Bot"
			private := decisionResult[decisionlog.WriteResult](t, call(recordTool, restricted), false)
			if !slices.Equal(private.Flags, []string{"unknown_member", "workspace_private"}) {
				t.Fatalf("workspace restriction was not flagged: %+v", private)
			}
			missing := decisionlog.IDPrefix + strings.Repeat("0", 64)
			invisible := call(historyTool, map[string]any{"decision_id": private.ID})
			if nonexistent := call(historyTool, map[string]any{"decision_id": missing}); nonexistent != invisible ||
				decisionResult[decisionToolError](t, invisible, true).Code != "not_found" {
				t.Fatalf("history leaked an invisible decision: %+v, %+v", invisible, nonexistent)
			}
			if reply := decisionRequest(t, handler, tokens[decisionlog.AgentMuse], historyTool, map[string]any{"decision_id": first.ID}); reply != invisible {
				t.Fatalf("history did not require read: %+v", reply)
			}
			if reply := decisionRequest(t, handler, tokens[decisionlog.AgentChatGPT], recordTool, args); !reply.IsError {
				t.Fatal("record accepted without capability")
			}
			assertDecisionAudit(t, root)
		})
	}
}

func assertDecisionAudit(t *testing.T, root string) {
	t.Helper()
	dir := filepath.Join(root, ".mdsys", "context", "v1", "audit")
	files, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	events := make(map[string]bool)
	for _, file := range files {
		data, err := os.ReadFile(filepath.Join(dir, file.Name()))
		var event contextcore.AuditEvent
		if err != nil || json.Unmarshal(data, &event) != nil {
			t.Fatalf("could not read audit event: %v", err)
		}
		events[event.Operation+"/"+event.Status] = true
	}
	for _, key := range []string{"record/ok", "record/conflict", "record/denied", "update/ok", "update/conflict", "history/ok", "history/denied"} {
		if !events[key] {
			t.Errorf("no audit event for %s", key)
		}
	}
}

func TestAgentRequestMetadataStoresNamesOnly(t *testing.T) {
	root, tokens, _ := decisionFixture(t)
	grok := tokens[decisionlog.AgentGrok]
	handler := agentHandler(root, AgentHTTPOptions{LogRequestMeta: true})
	call := func(handler http.Handler, token, method string, params any) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequest(http.MethodPost, "/mcp", strings.NewReader(mcpLine(t, "test-meta", method, params)))
		req.Header.Set("Content-Type", "application/json")
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Test-User", "TESTHEADERSECRET")
		req.Header.Set("Accept", "TESTACCEPTSECRET")
		resp := httptest.NewRecorder()
		handler.ServeHTTP(resp, req)
		return resp
	}
	path := filepath.Join(root, decisionlog.RequestMetaPath)
	if response := call(handler, "invalid", "ping", nil); response.Code != http.StatusUnauthorized {
		t.Fatalf("unexpected response to unauthenticated request: %d", response.Code)
	}
	if response := call(agentHTTPHandler(root), grok, "ping", nil); response.Code != http.StatusOK {
		t.Fatalf("unexpected response with logging disabled: %d", response.Code)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("request was logged without an authorized opt-in: %v", err)
	}
	info := map[string]any{"protocolVersion": protocolVersion, "clientInfo": map[string]string{
		"name": strings.Repeat("仮", 129), "version": strings.Repeat("1", 129),
	}}
	if response := call(handler, grok, "initialize", info); response.Code != http.StatusOK {
		t.Fatalf("initialize failed: %s", response.Body)
	}
	call(handler, grok, "tools/call", map[string]any{"name": recordTool, "arguments": newDecisionArgs("TESTBODYSECRET")})
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, value := range []string{grok, "Bearer", "application/json", "TESTHEADERSECRET", "TESTACCEPTSECRET", "TESTBODYSECRET"} {
		if bytes.Contains(raw, []byte(value)) {
			t.Fatal("request metadata contains a header value or tool argument")
		}
	}
	lines := bytes.Split(bytes.TrimSpace(raw), []byte{'\n'})
	if len(lines) != 2 {
		t.Fatalf("expected two log lines, got %d", len(lines))
	}
	var init, tool requestMeta
	if json.Unmarshal(lines[0], &init) != nil || json.Unmarshal(lines[1], &tool) != nil ||
		init.Method != "initialize" || init.Client == nil || utf8.RuneCountInString(init.Client.Name) != 128 ||
		len(init.Client.Version) != 128 || !slices.Equal(init.Headers, []string{"Accept", "Authorization", "Content-Type", "X-Test-User"}) ||
		tool.Method != "tools/call" || tool.Tool != recordTool || tool.Client != nil {
		t.Fatalf("unexpected logged metadata: %+v, %+v", init, tool)
	}
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		return w.Write(decisionlog.RequestMetaPath, make([]byte, maxRequestMeta), 0600)
	}); err != nil {
		t.Fatal(err)
	}
	if response := call(handler, grok, "ping", nil); response.Code != http.StatusOK {
		t.Fatalf("logging cap blocked the request: %d", response.Code)
	}
	full, err := os.ReadFile(path)
	if err != nil || len(full) != maxRequestMeta || bytes.Contains(full, []byte("ping")) {
		t.Fatalf("metadata cap failed: %v", err)
	}
}

func TestDecisionUpdateLegacyWithdrawal(t *testing.T) {
	root, tokens, _ := decisionFixture(t)
	handler := agentHTTPHandler(root)
	var old decisionlog.Entry
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		records, err := (decisionlog.Settings{}).ExtractSummary("2026-11-12_fixture.txt",
			[]byte("【Karte】【決定】合成の既存決定。"), "https://example.invalid/legacy", time.Now())
		if err != nil || len(records) != 1 {
			t.Fatalf("extract legacy record: %v", err)
		}
		records[0].VisibilityTags = []string{decisionlog.Internal}
		old, err = decisionlog.Accept(w, records[0])
		return err
	}); err != nil {
		t.Fatal(err)
	}
	call := func(tool string, input any) decisionReply {
		return decisionRequest(t, handler, tokens[decisionlog.AgentGrok], tool, input)
	}
	args := map[string]any{"decision_id": old.ID, "base_sha256": old.SHA256, "member": "TEST0001", "action": "edit", "content": "合成の編集"}
	if reply := call(updateTool, args); !reply.IsError {
		t.Fatal("legacy edit unexpectedly succeeded")
	}
	delete(args, "content")
	args["action"] = "withdraw"
	result := decisionResult[decisionlog.WriteResult](t, call(updateTool, args), false)
	history := decisionResult[contextcore.DecisionHistory](t, call(historyTool, map[string]any{"decision_id": old.ID}), false)
	if result.Status != decisionlog.Withdrawn || history.Decision.Version != decisionlog.Version ||
		history.Decision.Approval != nil || len(history.History) != 1 || history.History[0].Event != "withdrawn" {
		t.Fatalf("unexpected legacy withdrawal: %+v, %+v", result, history)
	}
}

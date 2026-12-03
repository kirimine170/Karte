package mcp

import (
	"encoding/json"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
	fm "karte/internal/frontmatter"
)

func reportFixture(t *testing.T) (string, map[string]string, contextcore.Policy) {
	t.Helper()
	root, tokens, policy := decisionFixture(t)
	grant := policy.Actors[decisionlog.AgentGrok]
	grant.Projects = []string{"agents"}
	grant.Capabilities = append(grant.Capabilities, contextcore.CapabilityWrite)
	policy.Actors[decisionlog.AgentGrok] = grant
	writeSharedPolicy(t, root, policy)
	return root, tokens, policy
}

func reportArgs() map[string]any {
	return map[string]any{"member": "secretary", "date": "2028-02-29", "content": "# 合成日報\n\nREPORT_TEST_812\n", "tags": []string{" 合成　資料 ", "Daily"}}
}

func TestWriteReport(t *testing.T) {
	root, tokens, _ := reportFixture(t)
	handler := agentHTTPHandlerWithContext(root, true)
	token := tokens[decisionlog.AgentGrok]
	args := reportArgs()
	call := func() decisionReply { return decisionRequest(t, handler, token, reportTool, args) }
	readResult := func(reply decisionReply) reportResult {
		t.Helper()
		var result reportResult
		if reply.IsError || json.Unmarshal([]byte(reply.Text), &result) != nil || result.Status != "ok" {
			t.Fatalf("report failed: %+v", reply)
		}
		return result
	}
	created := readResult(call())
	const docID = "report-KT-9001-2028-02-29"
	const relative = "content/agents/KT-9001/reports/2028-02-29.md"
	if created.DocID != docID || created.Path != relative || created.Action != "created" {
		t.Fatalf("unexpected result: %+v", created)
	}
	filename := filepath.Join(root, relative)
	raw, err := os.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	header, body := fm.ParseFrontMatter(string(raw))
	if canonical.Hash(raw) != created.SHA256 || header == nil || body != args["content"] ||
		header.Title != "テスト秘書 の日報 2028-02-29" ||
		!slices.Equal(fm.NormalizeTags(header.Tags), []string{"report", "daily", "合成 資料"}) ||
		header.Raw["sensitivity"] != "internal" || header.Raw["author"] != "テスト秘書" ||
		header.Raw["author_id"] != "KT-9001" || header.Raw["actor"] != decisionlog.AgentGrok ||
		header.Raw["self_declared"] != true {
		t.Fatalf("unexpected saved report: %s", raw)
	}
	if _, err := time.Parse(time.RFC3339, header.Raw["updated_at"].(string)); err != nil {
		t.Fatal(err)
	}
	checkConflict := func(sha string) {
		t.Helper()
		reply := call()
		var failure toolError
		if !reply.IsError || json.Unmarshal([]byte(reply.Text), &failure) != nil ||
			failure.Status != "conflict" || failure.Code != "conflict" || failure.SHA256 != sha {
			t.Fatalf("unexpected conflict: %+v", reply)
		}
	}
	checkConflict(created.SHA256)
	args["base_sha256"] = strings.Repeat("0", 64)
	checkConflict(created.SHA256)

	// Give the original a fixed timestamp so the test can detect a reset without waiting.
	originalTime := header.Raw["created_at"].(string)
	const earlier = "2026-01-02T03:04:05Z"
	raw = []byte(strings.Replace(string(raw), originalTime, earlier, 1))
	if err := os.WriteFile(filename, raw, 0600); err != nil {
		t.Fatal(err)
	}
	args["base_sha256"] = canonical.Hash(raw)
	args["member"] = "employee:TEST0001"
	args["title"] = "更新した合成日報"
	args["content"] = "REPORT_UPDATED_812\n"
	updated := readResult(call())
	raw, err = os.ReadFile(filename)
	if err != nil {
		t.Fatal(err)
	}
	header, body = fm.ParseFrontMatter(string(raw))
	if updated.Action != "updated" || updated.DocID != docID || updated.SHA256 != canonical.Hash(raw) ||
		header == nil || header.Raw["created_at"] != earlier || header.Raw["updated_at"] == earlier || body != args["content"] {
		t.Fatalf("unexpected update: %+v %s", updated, raw)
	}

	for tool, input := range map[string]map[string]any{
		"karte_search": {"query": "REPORT_UPDATED_812", "tags": []string{"daily"}},
		"karte_read":   {"doc_id": docID},
	} {
		reply := decisionRequest(t, handler, token, tool, input)
		for _, value := range []string{docID, relative, updated.SHA256, "REPORT_UPDATED_812"} {
			if reply.IsError || !strings.Contains(reply.Text, value) {
				t.Fatalf("%s missing %q: %+v", tool, value, reply)
			}
		}
	}

	delete(args, "base_sha256")
	args["member"] = "テスト担当"
	args["sensitivity"] = "public"
	if got := readResult(call()); got.DocID != "report-TEST0002-2028-02-29" {
		t.Fatalf("default namespace: %+v", got)
	}
}

func TestReportFrontMatterRoundTrip(t *testing.T) {
	root, tokens, _ := reportFixture(t)
	handler := agentHTTPHandlerWithContext(root, true)
	token := tokens[decisionlog.AgentGrok]
	members := filepath.Join(root, decisionlog.MembersPath)
	raw, err := os.ReadFile(members)
	if err != nil {
		t.Fatal(err)
	}
	var registry decisionlog.Registry
	if err := json.Unmarshal(raw, &registry); err != nil {
		t.Fatal(err)
	}
	const author = `author:"quote" # 'alias' \n`
	registry.Members[0].Name = author
	raw, err = json.Marshal(registry)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(members, raw, 0600); err != nil {
		t.Fatal(err)
	}

	args := reportArgs()
	args["member"] = "KT-9001"
	tags := []string{`foo:"bar"`, `-tag # 'comment'`, `[list] \n`}
	args["tags"] = tags
	wantTags := append([]string{"report", "daily"}, tags...)
	wantAction := "created"
	for _, title := range []string{`foo:"bar"`, `-foo:"bar" # 'note' \n`, "[list] foo:\"bar\"\n---\n次の行"} {
		args["title"] = title
		reply := decisionRequest(t, handler, token, reportTool, args)
		var result reportResult
		if reply.IsError || json.Unmarshal([]byte(reply.Text), &result) != nil || result.Action != wantAction {
			t.Fatalf("want %s: %+v", wantAction, reply)
		}
		args["base_sha256"] = result.SHA256
		wantAction = "updated"

		raw, err := os.ReadFile(filepath.Join(root, result.Path))
		if err != nil {
			t.Fatal(err)
		}
		header, _ := fm.ParseFrontMatter(string(raw))
		if header == nil || header.Raw["author"] != author {
			t.Fatalf("unexpected saved frontmatter: %s", raw)
		}
		reply = decisionRequest(t, handler, token, "karte_read", map[string]any{"doc_id": result.DocID})
		var read ReadOutput
		if reply.IsError || json.Unmarshal([]byte(reply.Text), &read) != nil || read.Document == nil ||
			read.Document.Title != title || !slices.Equal(read.Document.Tags, wantTags) || read.Document.SHA256 != result.SHA256 {
			t.Fatalf("unexpected read: %+v", reply)
		}
		reply = decisionRequest(t, handler, token, "karte_search", map[string]any{
			"query": "REPORT_TEST_812", "tags": tags,
		})
		var search SearchOutput
		if reply.IsError || json.Unmarshal([]byte(reply.Text), &search) != nil || len(search.Results) != 1 ||
			search.Results[0].Title != title || !slices.Equal(search.Results[0].Tags, wantTags) ||
			search.Results[0].SHA256 != result.SHA256 {
			t.Fatalf("unexpected search: %+v", reply)
		}
	}
}

func TestReportAuthorizationAndAudit(t *testing.T) {
	root, tokens, policy := reportFixture(t)
	shared, legacy := agentHTTPHandlerWithContext(root, true), agentHTTPHandler(root)
	token := tokens[decisionlog.AgentGrok]
	args := reportArgs()
	checkReportList := func(want bool, body string) {
		t.Helper()
		if strings.Contains(body, `"name":"`+reportTool+`"`) != want {
			t.Fatalf("report visibility want %v: %s", want, body)
		}
	}
	checkReportList(true, sharedCall(t, shared, token, "tools/list", nil).Body.String())
	checkReportList(false, sharedCall(t, legacy, token, "tools/list", nil).Body.String())
	checkReportList(false, sharedCall(t, shared, tokens[decisionlog.AgentChatGPT], "tools/list", nil).Body.String())
	checkReportError(t, decisionRequest(t, legacy, token, reportTool, args), "unauthorized")
	checkReportError(t, decisionRequest(t, shared, tokens[decisionlog.AgentChatGPT], reportTool, args), "unauthorized")
	if reply := decisionRequest(t, shared, token, reportTool, args); reply.IsError {
		t.Fatal(reply)
	}
	checkReportError(t, decisionRequest(t, shared, token, reportTool, args), "conflict")

	grant := policy.Actors[decisionlog.AgentGrok]
	grant.SensitivityCeiling = "public"
	policy.Actors[decisionlog.AgentGrok] = grant
	writeSharedPolicy(t, root, policy)
	checkReportError(t, decisionRequest(t, shared, token, reportTool, args), "unauthorized")
	args["sensitivity"] = "public"
	// Even a public replacement cannot reveal or overwrite an internal report.
	reply := decisionRequest(t, shared, token, reportTool, args)
	checkReportError(t, reply, "unauthorized")
	if strings.Contains(reply.Text, "sha256") {
		t.Fatalf("denial revealed hash: %+v", reply)
	}
	grant.Capabilities = []contextcore.Capability{contextcore.CapabilityRead}
	policy.Actors[decisionlog.AgentGrok] = grant
	writeSharedPolicy(t, root, policy)
	checkReportList(false, sharedCall(t, shared, token, "tools/list", nil).Body.String())
	checkReportError(t, decisionRequest(t, shared, token, reportTool, args), "unauthorized")

	dir := filepath.Join(root, ".mdsys", "context", "v1", "audit")
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	statuses := map[string]int{}
	for _, entry := range entries {
		raw, err := os.ReadFile(filepath.Join(dir, entry.Name()))
		var event contextcore.AuditEvent
		if err != nil || json.Unmarshal(raw, &event) != nil || event.Operation != "write" ||
			strings.Contains(string(raw), "REPORT_TEST_812") || strings.Contains(string(raw), "KT-9001") {
			t.Fatalf("unexpected audit: %s %v", raw, err)
		}
		statuses[event.Status]++
	}
	if !maps.Equal(statuses, map[string]int{"ok": 1, "conflict": 1, "denied": 5}) {
		t.Fatalf("unexpected audit counts: %v", statuses)
	}
}

func checkReportError(t *testing.T, reply decisionReply, code string) {
	t.Helper()
	var failure toolError
	if !reply.IsError || json.Unmarshal([]byte(reply.Text), &failure) != nil || failure.Code != code {
		t.Fatalf("want %q, got %+v", code, reply)
	}
}

func TestReportRejectsInvalidArguments(t *testing.T) {
	root, tokens, _ := reportFixture(t)
	handler := agentHTTPHandlerWithContext(root, true)
	for _, tc := range []struct {
		name, field string
		value       any
		code        string
	}{
		{"unknown member", "member", "unknown", "unknown_member"},
		{"date format", "date", "2028-2-29", "invalid_arguments"},
		{"invalid leap day", "date", "2027-02-29", "invalid_arguments"},
		{"date traversal", "date", "../escape", "invalid_arguments"},
		{"body bytes", "content", strings.Repeat("日", reportBodyLimit/3+1), "invalid_arguments"},
		{"frontmatter", "content", "\ufeff---\r\ntitle: bad\r\n---\r\nbody", "invalid_arguments"},
		{"malformed frontmatter", "content", "---\ntitle: [\n---\nbody", "invalid_arguments"},
		{"unknown field", "path", "elsewhere.md", "invalid_arguments"},
		{"too many tags", "tags", make([]string, 17), "invalid_arguments"},
		{"invalid tag", "tags", []string{"two,tags"}, "invalid_arguments"},
		{"sensitivity", "sensitivity", "restricted", "invalid_arguments"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			args := reportArgs()
			args[tc.field] = tc.value
			checkReportError(t, decisionRequest(t, handler, tokens[decisionlog.AgentGrok], reportTool, args), tc.code)
		})
	}
	if _, err := os.Stat(filepath.Join(root, "content", "agents")); !os.IsNotExist(err) {
		t.Fatalf("invalid call created report directory: %v", err)
	}
}

func TestReportCannotEscapePath(t *testing.T) {
	root, tokens, _ := reportFixture(t)
	handler := agentHTTPHandlerWithContext(root, true)
	token := tokens[decisionlog.AgentGrok]
	args := reportArgs()
	original, err := os.ReadFile(filepath.Join(root, decisionlog.MembersPath))
	if err != nil {
		t.Fatal(err)
	}
	// A custom roster pattern can admit path characters. The report path still cannot.
	var registry decisionlog.Registry
	if err := json.Unmarshal(original, &registry); err != nil {
		t.Fatal(err)
	}
	namespace := registry.Namespaces["teikoku"]
	namespace.Pattern = "^.*$"
	registry.Namespaces["teikoku"] = namespace
	registry.Members[0].IDs["teikoku"] = "../escape"
	raw, err := json.Marshal(registry)
	if err != nil {
		t.Fatal(err)
	}
	members := filepath.Join(root, decisionlog.MembersPath)
	if err := os.WriteFile(members, raw, 0600); err != nil {
		t.Fatal(err)
	}
	checkReportError(t, decisionRequest(t, handler, token, reportTool, args), "invalid_member_id")
	if err := os.WriteFile(members, original, 0600); err != nil {
		t.Fatal(err)
	}

	outside := t.TempDir()
	parent := filepath.Join(root, "content", "agents")
	if err := os.MkdirAll(parent, 0700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(parent, "KT-9001")); err != nil {
		t.Skipf("symlink unavailable: %v", err)
	}
	if reply := decisionRequest(t, handler, token, reportTool, args); !reply.IsError {
		t.Fatalf("symlink accepted: %+v", reply)
	}
	if entries, err := os.ReadDir(outside); err != nil || len(entries) != 0 {
		t.Fatalf("external directory changed: %v %v", entries, err)
	}
}

func TestConcurrentReportCreate(t *testing.T) {
	root, tokens, _ := reportFixture(t)
	handler := agentHTTPHandlerWithContext(root, true)
	token := tokens[decisionlog.AgentGrok]
	var replies [2]decisionReply
	var workers sync.WaitGroup
	for i := range replies {
		workers.Go(func() {
			replies[i] = decisionRequest(t, handler, token, reportTool, reportArgs())
		})
	}
	workers.Wait()
	if replies[0].IsError == replies[1].IsError {
		t.Fatalf("expected one successful write: %+v", replies)
	}
	for _, reply := range replies {
		if reply.IsError {
			checkReportError(t, reply, "conflict")
		}
	}
}

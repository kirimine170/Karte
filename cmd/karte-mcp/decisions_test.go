package main

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"karte/internal/canonical"
	"karte/internal/contextcore"
	"karte/internal/decisionlog"
)

func TestDecisionV02LocalCommands(t *testing.T) {
	root := t.TempDir()
	t.Setenv("KARTE_DATA_DIR", root)
	now := time.Date(2026, 11, 12, 12, 30, 0, 0, time.UTC)
	registry, err := os.ReadFile(filepath.Join("..", "..", "schemas", "decision-log", "v0.2", "fixtures", "valid-members.json"))
	if err != nil {
		t.Fatal(err)
	}
	var ids []string
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		settings := `{"businesses":{},"private_together":[],"decider":"テスト確認担当"}`
		if err := w.Write(decisionlog.SettingsPath, []byte(settings), 0600); err != nil {
			return err
		}
		registry := bytes.ReplaceAll(registry, []byte("^KT-[0-9]{4}$"), []byte("^KT-900[1-9]$"))
		if err := w.Write(decisionlog.MembersPath, registry, 0600); err != nil {
			return err
		}
		member := "未登録のテスト Bot"
		for i, business := range []string{"karte", "karte", "overall"} {
			result, err := decisionlog.RecordDecision(w, decisionlog.RecordInput{
				Member: &member, Business: business, Title: "合成件名", Content: "合成本文",
				Date: "2026-11-12", Sources: []decisionlog.Source{{URL: "https://example.invalid/test", SHA256: strings.Repeat("a", 64)}},
			}, decisionlog.AgentGrok, now.Add(time.Duration(i)*time.Second), func(decisionlog.Record, bool) error { return nil })
			if err != nil {
				return err
			}
			ids = append(ids, result.ID)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	command := func(wantCode int, args ...string) string {
		t.Helper()
		var stdout, stderr bytes.Buffer
		if got := run(args, strings.NewReader(""), &stdout, &stderr); got != wantCode {
			t.Fatalf("run(%v) = %d, want %d (%s)", args, got, wantCode, &stderr)
		}
		return stdout.String()
	}
	list := func(want []string, args ...string) {
		t.Helper()
		var entries []decisionlog.UnapprovedDecision
		output := command(0, append([]string{"--list-unapproved"}, args...)...)
		if err := json.Unmarshal([]byte(output), &entries); err != nil {
			t.Fatal(err)
		}
		seen := make([]string, 0, len(entries))
		for _, entry := range entries {
			if entry.Decider != "テスト確認担当" || entry.Approval.State != decisionlog.Unapproved ||
				!slices.Contains(entry.Flags, "unknown_member") {
				t.Fatalf("unexpected listing: %+v", entry)
			}
			seen = append(seen, entry.ID)
		}
		if !slices.Equal(seen, want) {
			t.Fatalf("list IDs %v, want %v", seen, want)
		}
	}
	list([]string{ids[2], ids[1], ids[0]})
	list([]string{ids[1], ids[0]}, "--business", "karte")
	if got := command(0, "--next-member-id", "teikoku"); got != "KT-9002\n" {
		t.Fatalf("next member ID = %q", got)
	}
	command(1, "--next-member-id", "employee")
	command(2, "--list-unapproved", "--agent-http", "127.0.0.1:0")
	command(2, "--log-request-meta")
	command(2, "--check", "--revoke-approval", ids[1])
	command(2, "--reject-decision", ids[1])
	command(0, "--approve-decision", ids[0], ids[1])
	list([]string{ids[2]})
	command(0, "--revoke-approval", ids[1])
	command(0, "--reject-decision", ids[1], "--note", "合成資料の確認")
	command(0, "--set-decision-member", ids[2], "secretary")
	command(0, "--set-decision-bot", ids[2], "TEST0002")

	wantEvents := [][]string{
		{"created", "approved"},
		{"created", "approved", "approval_revoked", "rejected"},
		{"created", "member_corrected", "member_corrected"},
	}
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		records, err := decisionlog.List(w)
		if err != nil {
			return err
		}
		for i, id := range ids {
			history, err := decisionlog.ReadHistory(w, id)
			if err != nil {
				return err
			}
			var events []string
			for _, entry := range history {
				events = append(events, entry.Event)
				if entry.Event != "created" && (entry.Actor != decisionlog.LocalActor || entry.Attribution != decisionlog.Local) {
					t.Fatalf("unexpected local history: %+v", entry)
				}
			}
			if !slices.Equal(events, wantEvents[i]) {
				t.Fatalf("history events %v, want %v", events, wantEvents[i])
			}
			entry := records[slices.IndexFunc(records, func(entry decisionlog.Entry) bool { return entry.ID == id })]
			switch i {
			case 0:
				if entry.Approval.State != decisionlog.Approved || entry.Approval.By != "テスト確認担当" || entry.Approval.At == "" {
					t.Fatalf("approval was not stored: %+v", entry.Approval)
				}
			case 1:
				if entry.Approval.State != decisionlog.Rejected || entry.Status != decisionlog.Withdrawn ||
					entry.Approval.Note != "合成資料の確認" || history[len(history)-1].Note != entry.Approval.Note {
					t.Fatalf("rejection was not stored: %+v", entry)
				}
			case 2:
				if entry.ProposedBy.ID != "TEST0002" || entry.ProposedBy.Namespace != "employee" ||
					entry.Owner.Name != "未登録のテスト Bot" || !slices.Contains(history[2].Flags, "missing_id") ||
					history[1].Member.ID != "KT-9001" {
					t.Fatalf("correction changed owner or used the wrong member: %+v", entry)
				}
			}
		}
		// The explicit grant takes priority over the fallback human role.
		policy := contextcore.DefaultPolicy()
		policy.Actors[decisionlog.LocalActor] = contextcore.ActorPolicy{
			Projects: []string{"karte"}, SensitivityCeiling: "restricted",
			Capabilities: []contextcore.Capability{contextcore.CapabilityRead},
		}
		data, err := json.Marshal(policy)
		if err != nil {
			return err
		}
		return w.Write(".mdsys/context/v1/policy.json", data, 0600)
	}); err != nil {
		t.Fatal(err)
	}
	command(1, "--list-unapproved")
	command(1, "--approve-decision", ids[2])
	t.Setenv("KARTE_DATA_DIR", "")
	command(2, "--list-unapproved")
	command(2, "--next-member-id", "teikoku")
}

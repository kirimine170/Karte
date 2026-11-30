package decisionlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"karte/internal/canonical"
)

func fixtureV02(t *testing.T, name string) []byte {
	t.Helper()
	data, err := os.ReadFile(filepath.Join("..", "..", "schemas", "decision-log", "v0.2", "fixtures", name+".json"))
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestMemberRegistry(t *testing.T) {
	raw := fixtureV02(t, "valid-members")
	registry, err := ParseMembers(raw)
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		input, business, namespace, id, name, kind string
		flags                                      []string
	}{
		{"  ＳＥＣＲＥＴＡＲＹ  ", "karte", "employee", "TEST0001", "テスト秘書", "bot", []string{}},
		{"teikoku:KT-9001", "karte", "employee", "TEST0001", "テスト秘書", "bot", []string{}},
		{"KT-9001", "overall", "teikoku", "KT-9001", "テスト秘書", "bot", []string{"outside_usual"}},
		{"TEST0001", "overall", "teikoku", "KT-9001", "テスト秘書", "bot", []string{"outside_usual"}},
		{"テスト担当", "overall", "employee", "TEST0002", "テスト担当", "person", []string{"missing_id"}},
		{"  " + strings.Repeat("仮", 130) + "  ", "karte", "", "", strings.Repeat("仮", 128), "", []string{"unknown_member"}},
	} {
		ref, flags := registry.Resolve(tc.input, tc.business)
		if ref != (MemberRef{tc.namespace, tc.id, tc.name, tc.kind}) || !slices.Equal(flags, tc.flags) {
			t.Errorf("Resolve(%q, %q) = %+v %v", tc.input, tc.business, ref, flags)
		}
	}
	employee, _ := registry.Resolve("TEST0001", "karte")
	teikoku, _ := registry.Resolve("TEST0001", "overall")
	other, _ := registry.Resolve("TEST0002", "karte")
	if !registry.sameMember(employee, teikoku) || registry.sameMember(teikoku, other) {
		t.Fatal("different namespaces did not preserve member identity")
	}
	used, err := ParseMembers(bytes.ReplaceAll(raw, []byte("^KT-[0-9]{4}$"), []byte("^KT-900[1-9]$")))
	if err != nil {
		t.Fatal(err)
	}
	if id, err := used.NextID("teikoku"); err != nil || id != "KT-9002" {
		t.Fatalf("NextID with occupied number = %q, %v", id, err)
	}
	reserved, err := ParseMembers(bytes.ReplaceAll(raw, []byte(`"next_format"`), []byte(`"reserved": ["KT-0001"], "next_format"`)))
	if err != nil {
		t.Fatal(err)
	}
	if id, err := reserved.NextID("teikoku"); err != nil || id != "KT-0002" {
		t.Fatalf("NextID with a reserved number = %q, %v", id, err)
	}
	if _, err := ParseMembers(bytes.ReplaceAll(raw, []byte(`"next_format"`), []byte(`"reserved": ["X1"], "next_format"`))); err == nil {
		t.Fatal("accepted a reserved ID that does not match the pattern")
	}
	if _, err := registry.NextID("employee"); err == nil {
		t.Fatal("generated ID without a format")
	}
	for _, changed := range [][]byte{
		fixtureV02(t, "invalid-members"),
		bytes.ReplaceAll(raw, []byte("TEST0002"), []byte("TEST0001")),
		bytes.ReplaceAll(raw, []byte("テスト担当"), []byte("ＳＥＣＲＥＴＡＲＹ")),
		bytes.ReplaceAll(raw, []byte("KT-9001"), []byte("KT-901")),
		bytes.ReplaceAll(raw, []byte("aliases"), []byte("labels")),
		bytes.ReplaceAll(raw, []byte("KT-%04d"), []byte("KT-%s")),
		bytes.ReplaceAll(raw, []byte(`"overall": "teikoku"`), []byte(`"overall": "unknown"`)),
	} {
		if _, err := ParseMembers(changed); err == nil {
			t.Error("accepted an invalid member registry")
		}
	}
	root := t.TempDir()
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		empty, err := LoadMembers(w)
		if err != nil {
			return err
		}
		if len(empty.Members) != 0 || empty.Default != "employee" || len(empty.Namespaces) != 2 {
			t.Errorf("missing file yielded %+v", empty)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

func TestRecordV02FixturesAndID(t *testing.T) {
	record, err := Decode(fixtureV02(t, "valid-record"))
	if err != nil {
		t.Fatal(err)
	}
	if id := NewID(record.Business, *record.ProposedBy, record.CreatedAt, record.Title); id != record.ID {
		t.Fatalf("NewID = %q, want %q", id, record.ID)
	}
	if got, want := NewID("karte", MemberRef{Name: "未登録"}, record.CreatedAt, record.Title),
		NewID("karte", MemberRef{ID: "未登録", Name: "別の表示名"}, record.CreatedAt, record.Title); got != want {
		t.Fatal("ID derivation did not use the display name as a fallback")
	}
	for _, change := range []func(*Record){
		func(r *Record) { r.Version = Version },
		func(r *Record) { r.Owner = nil },
		func(r *Record) { r.ProposedBy = nil },
		func(r *Record) { r.Title = strings.Repeat("仮", 201) },
		func(r *Record) { r.Approval = &Approval{State: "waiting"} },
		func(r *Record) { r.Approval = &Approval{State: Approved, At: r.Date} },
		func(r *Record) { r.Approval = &Approval{State: Rejected, Note: strings.Repeat("仮", 1001)} },
		func(r *Record) { r.CreatedAt = "" },
		func(r *Record) { r.Participants = make([]MemberRef, 33) },
		func(r *Record) { r.Related = []string{"http://example.invalid/doc"} },
		func(r *Record) { r.Sources = nil },
		func(r *Record) { r.Status = Open; r.Supersedes = IDPrefix + strings.Repeat("1", 64) },
	} {
		candidate := record
		change(&candidate)
		if err := candidate.Validate(); err == nil {
			t.Errorf("accepted invalid record %+v", candidate)
		}
	}
	if _, err := Decode(fixtureV02(t, "invalid-record")); err == nil {
		t.Fatal("accepted invalid attribution fixture")
	}
	legacy := filepath.Join("..", "..", "schemas", "decision-log", "v0.1", "fixtures", "valid.json")
	raw, err := os.ReadFile(legacy)
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatal(err)
	}
	fields["title"] = json.RawMessage("null")
	raw, err = json.Marshal(fields)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Decode(raw); err == nil {
		t.Fatal("accepted a v0.2 field in a v0.1 record")
	}
}

func TestDecisionHistoryRecoversInterruptedAppend(t *testing.T) {
	root := t.TempDir()
	now := time.Date(2026, 11, 12, 12, 30, 0, 0, time.UTC)
	authorize := func(Record, bool) error { return nil }
	member := "TEST0001"
	input := RecordInput{Member: &member, Business: "karte", Title: "合成の決定", Content: "合成の本文",
		Date: "2026-11-12", Sources: []Source{{"https://example.invalid/test", strings.Repeat("a", 64)}}, RequestID: "test-create"}
	for _, path := range []string{MembersPath, RequestMetaPath, historyDir, changePath} {
		if !IsStoragePath(path) {
			t.Errorf("%s is not hidden storage", path)
		}
	}
	if err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		created, err := RecordDecision(w, input, AgentGrok, now, authorize)
		if err != nil {
			return err
		}
		history := historyPath(created.ID)
		previous, err := w.Read(history)
		if err != nil {
			return err
		}
		content := "合成の変更"
		update := UpdateInput{ID: created.ID, BaseSHA256: created.SHA256, Member: input.Member, Action: "edit", Content: &content, RequestID: "test-update"}
		writeErr := errors.New("test write interruption")
		w.BeforeReplace = func(path string) error {
			if path == history {
				return writeErr
			}
			return nil
		}
		if _, err := UpdateDecision(w, update, AgentGrok, now.Add(time.Second), authorize); !errors.Is(err, writeErr) {
			t.Fatalf("wanted interrupted write, got %v", err)
		}
		interrupted, err := w.Read(history)
		if err != nil || !bytes.Equal(previous, interrupted) {
			t.Fatalf("first history line changed during interrupted write: %v", err)
		}
		w.BeforeReplace = nil
		result, err := UpdateDecision(w, update, AgentGrok, now.Add(2*time.Second), authorize)
		if err != nil {
			return err
		}
		retry, err := RecordDecision(w, input, AgentGrok, now.Add(2*time.Second), authorize)
		if err != nil || !reflect.DeepEqual(retry, created) {
			t.Fatalf("replayed creation returned %+v: %v", retry, err)
		}
		final, err := w.Read(history)
		if err != nil || !bytes.HasPrefix(final, previous) {
			t.Fatalf("old history was rewritten: %v", err)
		}
		events, err := ReadHistory(w, created.ID)
		if err != nil || len(events) != 2 || events[0].Event != "created" || events[1].Event != "updated" ||
			events[1].Before != created.SHA256 || events[1].After != result.SHA256 ||
			events[1].At != now.Add(time.Second).Format(time.RFC3339Nano) {
			t.Fatalf("unexpected history after recovery: %+v, %v", events, err)
		}
		if !IsStoragePath(history) {
			t.Fatal("history file is not excluded from exports and git")
		}
		if _, err := w.Read(changePath); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("pending change was not cleared: %v", err)
		}
		return nil
	}); err != nil {
		t.Fatal(err)
	}
}

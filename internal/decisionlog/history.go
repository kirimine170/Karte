package decisionlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"karte/internal/canonical"
)

const (
	logDirectory = ".mdsys/decision-log"
	historyDir   = logDirectory + "/history"
	changePath   = logDirectory + "/pending.json"
	maxHistory   = 4 * 1024 * 1024
	LocalActor   = "human:local-human"
)

type HistoryEvent struct {
	Version     string     `json:"schema_version"`
	Event       string     `json:"event"`
	DecisionID  string     `json:"decision_id"`
	At          string     `json:"at"`
	Actor       string     `json:"actor"`
	Member      *MemberRef `json:"member"`
	Attribution string     `json:"attribution"`
	Before      string     `json:"before_sha256"`
	After       string     `json:"after_sha256"`
	RequestID   string     `json:"request_id"`
	Flags       []string   `json:"flags"`
	Note        string     `json:"note"`
}

type historyLine struct {
	HistoryEvent
	RequestHash string `json:"request_sha256,omitempty"`
	Status      string `json:"result_status,omitempty"`
}

func historyPath(id string) string { return historyDir + "/" + id + ".jsonl" }

func readHistory(w *canonical.Writer, id string) ([]byte, []historyLine, error) {
	if !ValidID(id) {
		return nil, nil, fmt.Errorf("invalid decision ID")
	}
	data, err := readOptional(w, historyPath(id), maxHistory)
	if err != nil {
		return nil, nil, err
	}
	lines := []historyLine{}
	for line := range bytes.SplitSeq(data, []byte{'\n'}) {
		if len(line) == 0 {
			break
		}
		var entry historyLine
		if json.Unmarshal(line, &entry) != nil || entry.DecisionID != id || entry.validate() != nil {
			return nil, nil, fmt.Errorf("invalid decision history")
		}
		lines = append(lines, entry)
	}
	if len(data) > 0 && (data[len(data)-1] != '\n' || len(lines) != bytes.Count(data, []byte{'\n'})) {
		return nil, nil, fmt.Errorf("invalid decision history lines")
	}
	return data, lines, nil
}

func readOptional(w *canonical.Writer, path string, limit int64) ([]byte, error) {
	data, err := w.ReadLimit(path, limit)
	if errors.Is(err, os.ErrNotExist) {
		return nil, nil
	}
	return data, err
}

func (line historyLine) validate() error {
	switch line.Event {
	case "created", "updated", "superseded", "withdrawn", "approved", "rejected", "approval_revoked", "member_corrected":
	default:
		return fmt.Errorf("invalid decision history event")
	}
	if line.Version != Version2 || !ValidID(line.DecisionID) || !validHash(line.After) ||
		(line.Before != "" && !validHash(line.Before)) || !validRequestID(line.RequestID) ||
		line.Flags == nil || utf8.RuneCountInString(line.Note) > 1000 {
		return fmt.Errorf("invalid decision history fields")
	}
	if line.RequestHash != "" &&
		(!validHash(line.RequestHash) || line.RequestID == "" || line.Member == nil || !ValidAgent(line.Actor) ||
			(!active(line.Status) && line.Status != Withdrawn)) {
		return fmt.Errorf("invalid decision history replay data")
	}
	allowedFlags := []string{"unknown_member", "missing_id", "outside_usual", "other_owner", "overrode_approved", "workspace_private"}
	for i, flag := range line.Flags {
		if !slices.Contains(allowedFlags, flag) || slices.Contains(line.Flags[:i], flag) {
			return fmt.Errorf("invalid decision history flag")
		}
	}
	if _, err := time.Parse(time.RFC3339, line.At); err != nil {
		return fmt.Errorf("invalid decision history time")
	}
	if base := BaseAgent(line.Actor); base != "" {
		if line.Attribution == SelfDeclared {
			if line.Member != nil {
				return line.Member.validate()
			}
			if base != line.Actor && line.Event == "created" && line.RequestID == "" {
				return nil
			}
		}
		if line.Attribution == Verified && base != line.Actor && line.Member != nil && line.Member.ID != "" {
			return line.Member.validate()
		}
	}
	if line.Attribution == Local && line.Actor == LocalActor {
		if line.Member != nil {
			return line.Member.validate()
		}
		return nil
	}
	return fmt.Errorf("invalid decision history attribution")
}

func ReadHistory(w *canonical.Writer, id string) ([]HistoryEvent, error) {
	if err := recoverChange(w); err != nil {
		return nil, err
	}
	_, lines, err := readHistory(w, id)
	if err != nil {
		return nil, err
	}
	events := make([]HistoryEvent, 0, len(lines))
	for _, line := range lines {
		events = append(events, line.HistoryEvent)
	}
	return events, nil
}

type historyAppend struct {
	Line     historyLine `json:"line"`
	Expected *string     `json:"expected"`
	Result   string      `json:"result"`
}

// The pending change lets the next reader finish an interrupted write without
// appending twice or replacing a file that has changed in the meantime.
type pendingChange struct {
	Record   Record          `json:"record"`
	Expected *string         `json:"expected"`
	Appends  []historyAppend `json:"appends"`
}

func saveChange(w *canonical.Writer, record Record, expected *string, lines ...historyLine) (Entry, error) {
	data, err := encodeRecord(record)
	if err != nil {
		return Entry{}, err
	}
	hash := canonical.Hash(data)
	current, err := readOptional(w, Path(record.ID), maxRecordBytes)
	if err != nil {
		return Entry{}, err
	}
	if !equalHash(dataHash(current), expected) {
		return Entry{}, canonical.ErrConflict
	}
	change := pendingChange{Record: record, Expected: expected}
	for _, line := range lines {
		if line.DecisionID == record.ID {
			line.After = hash
		}
		raw, _, err := readHistory(w, line.DecisionID)
		if err != nil {
			return Entry{}, err
		}
		next, err := appendLine(raw, line)
		if err != nil {
			return Entry{}, err
		}
		change.Appends = append(change.Appends, historyAppend{Line: line, Expected: dataHash(raw), Result: canonical.Hash(next)})
	}
	encoded, err := json.Marshal(change)
	if err != nil {
		return Entry{}, err
	}
	if err := w.WriteCAS(changePath, nil, encoded, 0600); err != nil {
		return Entry{}, err
	}
	if err := change.apply(w, data); err != nil {
		return Entry{}, err
	}
	return Entry{Record: record, stored: record, SHA256: hash}, nil
}

func recoverChange(w *canonical.Writer) error {
	data, err := readOptional(w, changePath, 512*1024)
	if err != nil || data == nil {
		return err
	}
	var change pendingChange
	if json.Unmarshal(data, &change) != nil || len(change.Appends) == 0 || len(change.Appends) > 2 {
		return fmt.Errorf("invalid pending decision change")
	}
	record, err := encodeRecord(change.Record)
	if err != nil {
		return err
	}
	return change.apply(w, record)
}

func (change pendingChange) apply(w *canonical.Writer, record []byte) error {
	type fileWrite struct {
		path     string
		expected *string
		data     []byte
	}
	var writes []fileWrite
	path := Path(change.Record.ID)
	current, err := readOptional(w, path, maxRecordBytes)
	if err != nil {
		return err
	}
	if !bytes.Equal(current, record) {
		if !equalHash(dataHash(current), change.Expected) {
			return canonical.ErrConflict
		}
		writes = append(writes, fileWrite{path, change.Expected, record})
	}
	seen := map[string]bool{}
	for _, item := range change.Appends {
		id := item.Line.DecisionID
		if seen[id] || (id != change.Record.ID && id != change.Record.Supersedes) || item.Line.validate() != nil {
			return fmt.Errorf("invalid pending decision history")
		}
		seen[id] = true
		if id != change.Record.ID {
			target, err := readOptional(w, Path(id), maxRecordBytes)
			if err != nil {
				return err
			}
			if canonical.Hash(target) != item.Line.Before || item.Line.Before != item.Line.After {
				return canonical.ErrConflict
			}
		}
		raw, _, err := readHistory(w, id)
		if err != nil {
			return err
		}
		hash := dataHash(raw)
		if hash != nil && *hash == item.Result {
			continue
		}
		if !equalHash(hash, item.Expected) {
			return canonical.ErrConflict
		}
		next, err := appendLine(raw, item.Line)
		if err != nil {
			return err
		}
		if canonical.Hash(next) != item.Result {
			return fmt.Errorf("invalid pending decision history hash")
		}
		writes = append(writes, fileWrite{historyPath(id), item.Expected, next})
	}
	for _, file := range writes {
		if err := w.WriteCAS(file.path, file.expected, file.data, 0600); err != nil {
			return err
		}
	}
	return w.Remove(changePath)
}

func appendLine(data []byte, line historyLine) ([]byte, error) {
	if err := line.validate(); err != nil {
		return nil, err
	}
	encoded, err := json.Marshal(line)
	if err != nil {
		return nil, err
	}
	if len(data)+len(encoded)+1 > maxHistory {
		return nil, fmt.Errorf("decision history exceeds capacity")
	}
	return append(append(bytes.Clone(data), encoded...), '\n'), nil
}

func dataHash(data []byte) *string {
	if data == nil {
		return nil
	}
	hash := canonical.Hash(data)
	return &hash
}

func equalHash(a, b *string) bool {
	return (a == nil && b == nil) || (a != nil && b != nil && *a == *b)
}

func validHash(hash string) bool { return ValidID(IDPrefix + hash) }

func validRequestID(id string) bool {
	return utf8.RuneCountInString(id) <= 128 && strings.TrimSpace(id) == id && !strings.ContainsAny(id, "\r\n\x00")
}

package decisionlog

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"karte/internal/canonical"
)

const maxRecordBytes = 256 * 1024

const RequestMetaPath = ".mdsys/context/v1/request-meta.jsonl"

type Entry struct {
	Record
	SHA256 string
	stored Record
}

func Path(id string) string { return Directory + "/" + id + ".md" }

func IsPath(path string) bool {
	path = strings.ToLower(filepath.ToSlash(path))
	return path == Directory || strings.HasPrefix(path, Directory+"/")
}

func IsStoragePath(path string) bool {
	path = strings.ToLower(filepath.ToSlash(path))
	return path == SettingsPath || path == MembersPath || path == RequestMetaPath ||
		path == logDirectory || strings.HasPrefix(path, logDirectory+"/") || path == ".mdsys/decision-agents.json" || path == ".mdsys/decision-sync" || strings.HasPrefix(path, ".mdsys/decision-sync/") ||
		strings.HasPrefix(path, ".mdsys/context/v1/responses/") || IsPath(path) || (strings.HasPrefix(path, ".mdsys/ephy/outbox/") &&
		strings.HasSuffix(path, ".json") && ValidID(strings.TrimSuffix(filepath.Base(path), ".json")))
}

func Decode(data []byte) (Record, error) {
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	var record Record
	if err := decoder.Decode(&record); err != nil {
		return Record{}, err
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return Record{}, fmt.Errorf("invalid decision record JSON")
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return Record{}, err
	}
	for _, key := range []string{"supersedes", "replaced_by"} {
		if value, ok := fields[key]; !ok || bytes.Equal(value, []byte("null")) {
			return Record{}, fmt.Errorf("decision field %s is required", key)
		}
	}
	versionFields := []string{"title", "owner", "proposed_by", "participants", "related", "attribution", "approval", "created_at"}
	for field, value := range fields {
		if !slices.Contains(versionFields, strings.ToLower(field)) {
			continue
		}
		if record.Version == Version {
			return Record{}, fmt.Errorf("decision field %s requires version 0.2", field)
		}
		if bytes.Equal(value, []byte("null")) {
			return Record{}, fmt.Errorf("decision field %s cannot be null", field)
		}
		if strings.EqualFold(field, "approval") {
			var approval map[string]json.RawMessage
			if err := json.Unmarshal(value, &approval); err != nil {
				return Record{}, err
			}
			for _, key := range []string{"state", "at", "by", "note"} {
				if value := approval[key]; value == nil || bytes.Equal(value, []byte("null")) {
					return Record{}, fmt.Errorf("decision approval field %s is required", key)
				}
			}
		}
	}
	return record, record.Validate()
}

func load(w *canonical.Writer) (map[string]Entry, error) {
	if err := recoverChange(w); err != nil {
		return nil, err
	}
	entries := make(map[string]Entry)
	files, err := w.Entries(Directory)
	if errors.Is(err, os.ErrNotExist) {
		return entries, nil
	}
	if err != nil {
		return nil, err
	}
	for _, file := range files {
		id, ok := strings.CutSuffix(file.Name(), ".md")
		if !ok || !ValidID(id) {
			continue
		}
		data, err := w.ReadLimit(Path(id), maxRecordBytes)
		if err != nil {
			return nil, err
		}
		encoded, _, ok := strings.Cut(strings.TrimPrefix(string(data), "---\n"), "\n---\n")
		if !ok || !bytes.HasPrefix(data, []byte("---\n")) {
			return nil, fmt.Errorf("invalid decision document")
		}
		record, err := Decode([]byte(encoded))
		if err != nil || record.ID != id || record.Status == Superseded {
			return nil, fmt.Errorf("invalid stored decision")
		}
		entries[id] = Entry{Record: record, stored: record, SHA256: canonical.Hash(data)}
	}
	if err := applyReplacements(entries); err != nil {
		return nil, err
	}
	return entries, nil
}

func applyReplacements(entries map[string]Entry) error {
	for id, next := range entries {
		if next.Supersedes == "" {
			continue
		}
		old, ok := entries[next.Supersedes]
		if !ok || old.Business != next.Business || old.ReplacedBy != "" || old.Status == Withdrawn {
			return fmt.Errorf("invalid or competing decision replacement")
		}
		old.Status = Superseded
		old.ReplacedBy = id
		oldTime, _ := time.Parse(time.RFC3339Nano, old.UpdatedAt)
		nextTime, _ := time.Parse(time.RFC3339Nano, next.UpdatedAt)
		if nextTime.After(oldTime) {
			old.UpdatedAt = next.UpdatedAt
		}
		entries[old.ID] = old
	}
	visited := 0
	for id, entry := range entries {
		if entry.Supersedes == "" {
			for cursor := id; cursor != ""; cursor = entries[cursor].ReplacedBy {
				visited++
			}
		}
	}
	if visited != len(entries) {
		return fmt.Errorf("cyclic decision replacement")
	}
	return nil
}

func List(w *canonical.Writer) ([]Entry, error) {
	entries, err := load(w)
	if err != nil {
		return nil, err
	}
	settings, err := LoadSettings(w)
	if err != nil {
		return nil, err
	}
	result := make([]Entry, 0, len(entries))
	for _, entry := range entries {
		if settings.requiresPrivate(entry.Record) {
			entry.Visibility = Private
			entry.PublicationRestriction = WorkspacePrivate
		}
		result = append(result, entry)
	}
	// Evaluate the same workspace snapshot for search, read and export,
	// regardless of which records a particular request selects.
	restricted := make(map[int]bool)
	for _, pair := range settings.publicationPairs() {
		var first, second []int
		for i, entry := range result {
			if entry.PublicationRestriction != "" || !entry.Record.shareable() {
				continue
			}
			if mentionsBusiness(entry.Record, pair[0]) {
				first = append(first, i)
			}
			if mentionsBusiness(entry.Record, pair[1]) {
				second = append(second, i)
			}
		}
		if len(first) > 0 && len(second) > 0 {
			for _, i := range append(first, second...) {
				restricted[i] = true
			}
		}
	}
	for i := range restricted {
		result[i].Visibility = Private
		result[i].PublicationRestriction = WorkspacePrivate
	}
	sort.Slice(result, func(i, j int) bool {
		if result[i].Date == result[j].Date {
			return result[i].ID < result[j].ID
		}
		return result[i].Date < result[j].Date
	})
	return result, nil
}

func encodeRecord(record Record) ([]byte, error) {
	if err := record.Validate(); err != nil {
		return nil, err
	}
	encoded, err := json.MarshalIndent(record, "", "  ")
	if err != nil {
		return nil, err
	}
	data := []byte("---\n" + string(encoded) + "\n---\n" + record.Content + "\n")
	if len(data) > maxRecordBytes {
		return nil, fmt.Errorf("decision document exceeds capacity")
	}
	return data, nil
}

func write(w *canonical.Writer, record Record, expected *string) (Entry, error) {
	data, err := encodeRecord(record)
	if err != nil {
		return Entry{}, err
	}
	if err := w.WriteCAS(Path(record.ID), expected, data, 0600); err != nil {
		return Entry{}, err
	}
	return Entry{Record: record, stored: record, SHA256: canonical.Hash(data)}, nil
}

// Accept writes one immutable replacement edge, so the old and new status change together.
func Accept(w *canonical.Writer, record Record) (Entry, error) {
	return accept(w, record, nil)
}

func accept(w *canonical.Writer, record Record, submitted *historyLine) (Entry, error) {
	entries, err := load(w)
	if err != nil {
		return Entry{}, err
	}
	if _, exists := entries[record.ID]; exists {
		return Entry{}, fmt.Errorf("decision ID is already recorded")
	}
	if (record.Version != Version && submitted == nil) || (record.Status != Decided && record.Status != Open) {
		return Entry{}, fmt.Errorf("a reviewed proposal must be decided or open")
	}
	settings, err := LoadSettings(w)
	if err != nil {
		return Entry{}, err
	}
	if err := requireReviewer(settings, record.Decider); err != nil {
		return Entry{}, err
	}
	var old Entry
	if record.Supersedes != "" {
		var ok bool
		old, ok = entries[record.Supersedes]
		if !ok || old.Business != record.Business || (old.Status != Decided && old.Status != Open) {
			return Entry{}, fmt.Errorf("replacement requires an active decision in the same business")
		}
		if record.shareable() && (!old.Record.shareable() || settings.requiresPrivate(old.Record)) {
			return Entry{}, fmt.Errorf("a public decision cannot replace a private decision")
		}
	}
	if record.shareable() && settings.requiresPrivate(record) {
		return Entry{}, fmt.Errorf("decision is restricted to the workspace")
	}
	var lines []historyLine
	if submitted != nil {
		lines = append(lines, *submitted)
	}
	if old.Version == Version2 {
		line := localLine(old.ID, "superseded", record.UpdatedAt, old.SHA256)
		line.After = old.SHA256
		if old.Approval.State == Approved {
			line.Flags = append(line.Flags, "overrode_approved")
		}
		lines = append(lines, line)
	}
	if len(lines) > 0 {
		return saveChange(w, record, nil, lines...)
	}
	return write(w, record, nil)
}

func Withdraw(w *canonical.Writer, id, now string) error {
	settings, err := LoadSettings(w)
	if err != nil {
		return err
	}
	entries, err := load(w)
	if err != nil {
		return err
	}
	entry, ok := entries[id]
	if !ok || entry.Status == Superseded {
		return fmt.Errorf("withdrawal requires an active decision")
	}
	if entry.Version == Version {
		if err := requireReviewer(settings, Reviewer); err != nil {
			return err
		}
	} else if !validLabel(settings.Decider) {
		return fmt.Errorf("decision reviewer is not configured")
	}
	if entry.Status == Withdrawn {
		return nil
	}
	entry.Status, entry.UpdatedAt = Withdrawn, now
	if entry.Version == Version2 {
		line := localLine(id, "withdrawn", now, entry.SHA256)
		if entry.Approval.State == Approved {
			line.Flags = append(line.Flags, "overrode_approved")
		}
		line.Flags = restrict(settings, &entry.Record, line.Flags)
		_, err = saveChange(w, entry.Record, &entry.SHA256, line)
		return err
	}
	_, err = write(w, entry.Record, &entry.SHA256)
	return err
}

// MergeSources preserves the first observed revision of each source URL.
func MergeSources(existing, additional []Source) []Source {
	result := append([]Source(nil), existing...)
	seen := make(map[string]bool, len(existing))
	for _, source := range result {
		seen[source.URL] = true
	}
	for _, source := range additional {
		if !seen[source.URL] {
			result = append(result, source)
			seen[source.URL] = true
		}
	}
	return result
}

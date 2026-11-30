package decisionlog

import (
	"fmt"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"karte/internal/canonical"
)

type UnapprovedDecision struct {
	Record
	SHA256 string   `json:"sha256"`
	Flags  []string `json:"flags"`
}

func ListUnapproved(w *canonical.Writer, business string, authorize func(Record) error) ([]UnapprovedDecision, error) {
	entries, err := List(w)
	if err != nil {
		return nil, err
	}
	result := []UnapprovedDecision{}
	for _, entry := range entries {
		if entry.Version != Version2 || !active(entry.Status) || entry.Approval.State != Unapproved ||
			(business != "" && entry.Business != business) || authorize(entry.Record) != nil {
			continue
		}
		_, lines, err := readHistory(w, entry.ID)
		if err != nil {
			return nil, err
		}
		flags := []string{}
		if len(lines) != 0 {
			flags = lines[len(lines)-1].Flags
		}
		result = append(result, UnapprovedDecision{Record: entry.Record, SHA256: entry.SHA256, Flags: flags})
	}
	sort.Slice(result, func(i, j int) bool {
		first, _ := time.Parse(time.RFC3339, result[i].CreatedAt)
		second, _ := time.Parse(time.RFC3339, result[j].CreatedAt)
		if first.Equal(second) {
			return result[i].ID < result[j].ID
		}
		return first.After(second)
	})
	return result, nil
}

func ReviewDecision(w *canonical.Writer, id, event, note, member string, now time.Time, authorize func(Record) error) (Entry, error) {
	if !ValidID(id) {
		return Entry{}, fmt.Errorf("invalid decision ID")
	}
	entries, err := List(w)
	if err != nil {
		return Entry{}, err
	}
	prior := entryByID(entries, id)
	if prior.ID == "" || prior.Version != Version2 {
		return Entry{}, ErrDecisionNotFound
	}
	if err := authorize(prior.Record); err != nil {
		return Entry{}, err
	}
	if prior.Status == Superseded {
		return Entry{}, fmt.Errorf("a superseded decision cannot be changed")
	}
	settings, err := LoadSettings(w)
	if err != nil {
		return Entry{}, err
	}
	if !validLabel(settings.Decider) {
		return Entry{}, fmt.Errorf("decision reviewer is not configured")
	}
	at := now.UTC().Format(time.RFC3339Nano)
	record := prior.stored
	line := localLine(id, event, at, prior.SHA256)
	switch event {
	case "approved", "rejected":
		record.Approval = &Approval{State: Approved, At: at, By: settings.Decider}
		if event == "rejected" {
			note = strings.TrimSpace(note)
			if note == "" || utf8.RuneCountInString(note) > 1000 {
				return Entry{}, fmt.Errorf("rejection requires a note of 1 to 1000 characters")
			}
			if prior.Approval.State == Approved {
				line.Flags = append(line.Flags, "overrode_approved")
			}
			record.Status = Withdrawn
			record.Approval.State, record.Approval.Note = Rejected, note
			line.Note = note
		}
	case "approval_revoked":
		if prior.Approval.State == Approved {
			line.Flags = append(line.Flags, "overrode_approved")
		}
		record.Approval = &Approval{State: Unapproved}
	case "member_corrected":
		registry, err := LoadMembers(w)
		if err != nil {
			return Entry{}, err
		}
		ref, flags := registry.Resolve(member, record.Business)
		if record.Attribution == Verified && !registry.sameMember(ref, *record.ProposedBy) {
			record.Attribution = Local
		}
		record.ProposedBy, line.Member, line.Flags = &ref, &ref, flags
	default:
		return Entry{}, fmt.Errorf("invalid local decision action")
	}
	record.UpdatedAt = at
	line.Flags = restrict(settings, &record, line.Flags)
	return saveChange(w, record, &prior.SHA256, line)
}

func localLine(id, event, at, before string) historyLine {
	return historyLine{HistoryEvent: HistoryEvent{
		Version: Version2, Event: event, DecisionID: id, At: at, Actor: LocalActor,
		Attribution: Local, Before: before, Flags: []string{},
	}}
}

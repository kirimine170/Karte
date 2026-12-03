package inbox

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"karte/internal/canonical"
	"karte/internal/ephyoutbox"
	fm "karte/internal/frontmatter"

	"gopkg.in/yaml.v3"
)

const (
	Directory = "content/inbox"
	storage   = ".mdsys/inbox"
	statePath = storage + "/state.json"
	eventsDir = storage + "/events"
	Local     = "local-human"
)

func IsPath(path string) bool {
	path = strings.ToLower(filepath.ToSlash(path))
	return path == Directory || strings.HasPrefix(path, Directory+"/")
}

func IsMessagePath(path string) bool {
	parts := strings.Split(filepath.ToSlash(path), "/")
	if !IsPath(path) || len(parts) != 5 || !validID(parts[3]) || parts[4] != "message.md" {
		return false
	}
	_, err := time.Parse("2006-01", parts[2])
	return err == nil
}

func IsStoragePath(path string) bool {
	path = strings.ToLower(filepath.ToSlash(path))
	return IsPath(path) || path == storage || strings.HasPrefix(path, storage+"/")
}

type Sender struct {
	ID   string `json:"id"`
	Type string `json:"type"`
}

type State struct {
	Read      bool      `json:"read"`
	ReadAt    time.Time `json:"read_at"`
	Trashed   bool      `json:"trashed"`
	TrashedAt time.Time `json:"trashed_at"`
	Status    string    `json:"status"`
	StatusAt  time.Time `json:"status_at"`
}

type Item struct {
	ID         string         `json:"id"`
	Path       string         `json:"path"`
	From       Sender         `json:"from"`
	Subject    string         `json:"subject"`
	ReceivedAt time.Time      `json:"received_at"`
	State      State          `json:"state"`
	Body       string         `json:"body"`
	Metadata   map[string]any `json:"metadata"`
	Events     []Event        `json:"events"`
}

type Event struct {
	Type   string    `json:"type"`
	At     time.Time `json:"at"`
	Actor  string    `json:"actor"`
	Before string    `json:"before_sha256"`
	After  string    `json:"after_sha256"`
	Auto   bool      `json:"auto,omitempty"`
	Path   string    `json:"path,omitempty"`
	SHA256 string    `json:"sha256,omitempty"`
}

type Store struct{ Root string }

func SenderMode(root, id string) (string, error) {
	mode := "incoming"
	err := canonical.WithWriter(root, func(w *canonical.Writer) error {
		data, err := w.ReadLimit(storage+"/config.json", 64*1024)
		if os.IsNotExist(err) {
			return nil
		}
		if err != nil {
			return err
		}
		var config struct {
			Senders map[string]string `json:"senders"`
		}
		decoder := json.NewDecoder(bytes.NewReader(data))
		decoder.DisallowUnknownFields()
		if err := decoder.Decode(&config); err != nil {
			return err
		}
		if !json.Valid(data) {
			return fmt.Errorf("invalid inbox configuration")
		}
		for _, value := range config.Senders {
			if value != "incoming" && value != "review" {
				return fmt.Errorf("invalid inbox sender mode")
			}
		}
		if value, ok := config.Senders[id]; ok {
			mode = value
		}
		return nil
	})
	return mode, err
}

func eventPath(id string) string { return eventsDir + "/" + id + ".jsonl" }
func validID(id string) bool {
	return len(id) == 64 && strings.Trim(id, "0123456789abcdef") == ""
}

func readEvents(w *canonical.Writer, id string) ([]Event, []byte, error) {
	if !validID(id) {
		return nil, nil, fmt.Errorf("invalid inbox ID")
	}
	data, err := w.Read(eventPath(id))
	if os.IsNotExist(err) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	var events []Event
	for _, line := range bytes.Split(bytes.TrimSuffix(data, []byte("\n")), []byte("\n")) {
		var event Event
		if err := json.Unmarshal(line, &event); err != nil {
			return nil, nil, err
		}
		events = append(events, event)
	}
	if events[0].Type != "received" || !IsPath(events[0].Path) {
		return nil, nil, fmt.Errorf("invalid inbox history")
	}
	return events, data, nil
}

func appendEvents(w *canonical.Writer, id string, prefix []byte, events ...Event) error {
	var expected *string
	if prefix != nil {
		digest := canonical.Hash(prefix)
		expected = &digest
	}
	var next bytes.Buffer
	next.Write(prefix)
	for _, event := range events {
		if err := json.NewEncoder(&next).Encode(event); err != nil {
			return err
		}
	}
	// Keep the existing lines intact and publish the complete new lines atomically.
	return w.WriteCAS(eventPath(id), expected, next.Bytes(), 0600)
}

func project(events []Event) State {
	first := events[0].At
	state := State{ReadAt: first, TrashedAt: first, Status: "inbox", StatusAt: first}
	for _, event := range events[1:] {
		switch event.Type {
		case "read", "unread":
			state.Read, state.ReadAt = event.Type == "read", event.At
		case "trashed", "restored":
			state.Trashed, state.TrashedAt = event.Type == "trashed", event.At
		case "filed":
			state.Status, state.StatusAt = "filed", event.At
		case "returned":
			state.Status, state.StatusAt = "inbox", event.At
		}
	}
	return state
}

func allEvents(w *canonical.Writer) (map[string][]Event, error) {
	all := make(map[string][]Event)
	entries, err := w.Entries(eventsDir)
	if os.IsNotExist(err) {
		return all, nil
	}
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		id, ok := strings.CutSuffix(entry.Name(), ".jsonl")
		if !ok || !validID(id) {
			continue
		}
		events, err := recoverReturn(w, id)
		if err != nil {
			return nil, err
		}
		if len(events) > 0 {
			all[id] = events
		}
	}
	return all, nil
}

func syncState(w *canonical.Writer) error {
	all, err := allEvents(w)
	if err != nil {
		return err
	}
	return writeState(w, all)
}

func writeState(w *canonical.Writer, all map[string][]Event) error {
	if len(all) == 0 {
		return nil
	}
	states := make(map[string]State, len(all))
	for id, events := range all {
		states[id] = project(events)
	}
	data, err := json.MarshalIndent(states, "", "  ")
	if err != nil {
		return err
	}
	data = append(data, '\n')
	current, err := w.CurrentHash(statePath)
	if err != nil {
		return err
	}
	if current != nil && *current == canonical.Hash(data) {
		return nil
	}
	return w.WriteCAS(statePath, current, data, 0600)
}

func textField(m map[string]any, name string) string {
	value, _ := m[name].(string)
	return value
}

// Receive can run inside the same canonical write as decision review.
func Receive(w *canonical.Writer, proposal ephyoutbox.Proposal, sender Sender, filed *ephyoutbox.Receipt) (string, string, string, error) {
	if proposal.Sensitivity != "public" && proposal.Sensitivity != "internal" {
		return "", "", "", fmt.Errorf("inbox sensitivity requires review")
	}
	if filed != nil && (filed.Result != "accepted" || filed.RelativePath == nil || filed.ResultingSHA256 == nil) {
		return "", "", "", fmt.Errorf("invalid filing receipt")
	}
	id := canonical.Hash([]byte(proposal.CandidateID))
	events, prefix, err := readEvents(w, id)
	if err != nil {
		return "", "", "", err
	}
	if len(events) != 0 {
		digest, err := w.CurrentHash(events[0].Path)
		if err != nil {
			return "", "", "", err
		}
		lastHash := events[0].After
		for _, event := range events[1:] {
			if event.Type == "edited" {
				lastHash = event.After
			}
		}
		if digest == nil || *digest != lastHash {
			return "", "", "", canonical.ErrConflict
		}
		if err := syncState(w); err != nil {
			return "", "", "", err
		}
		return id, events[0].Path, events[0].After, nil
	}

	created, err := time.Parse(time.RFC3339, proposal.CreatedAt)
	if err != nil {
		return "", "", "", err
	}
	path := Directory + "/" + created.UTC().Format("2006-01") + "/" + id + "/message.md"
	now := time.Now().UTC()
	front := proposal.ProposedFrontmatter
	subject := textField(front, "subject")
	if subject == "" {
		subject = textField(front, "title")
	}
	if subject == "" {
		subject = "受信した文書"
	}
	thread := textField(front, "thread_id")
	if thread == "" {
		thread = id
	}
	labels := []string{}
	if list, ok := front["labels"].([]any); ok {
		for _, label := range list {
			if text, ok := label.(string); ok {
				labels = append(labels, text)
			}
		}
	}
	if proposal.Placement.Kind == "decision" {
		labels = append(labels, "decision")
	}
	itemDir := strings.TrimSuffix(path, "/message.md")
	attachments, err := importAttachments(w, itemDir, proposal)
	if err != nil {
		return "", "", "", err
	}
	placement, err := json.Marshal(proposal.Placement)
	if err != nil {
		return "", "", "", err
	}
	var hint map[string]any
	if err := json.Unmarshal(placement, &hint); err != nil {
		return "", "", "", err
	}
	meta := map[string]any{
		"doc_id": "incoming-" + id, "kind": "message", "project": "inbox",
		"from": sender, "to": []string{Local}, "subject": subject, "title": subject,
		"received_at": now, "thread_id": thread, "attachments": attachments,
		"labels": labels, "sensitivity": proposal.Sensitivity, "visibility": []string{Local, sender.ID},
		"origin":    map[string]string{"candidate_id": proposal.CandidateID, "producer": sender.ID},
		"placement": hint, "untrusted": true,
	}
	if proposal.Operation == "append" {
		meta["operation"] = proposal.Operation
		meta["target_doc_id"] = proposal.TargetDocID
		meta["target_relative_path"] = proposal.TargetRelativePath
		meta["base_sha256"] = proposal.BaseSHA256
		meta["proposed_frontmatter"] = front
	}
	if reply := textField(front, "in_reply_to"); reply != "" {
		meta["in_reply_to"] = reply
	}
	formatted, err := fm.FormatDocument(meta, proposal.ProposedBody)
	if err != nil {
		return "", "", "", err
	}
	raw := []byte(formatted)
	if old, err := w.Read(path); err == nil {
		item, err := decodeItem(id, path, old)
		if err != nil || item.From != sender || item.Metadata["doc_id"] != "incoming-"+id || item.Body != proposal.ProposedBody {
			return "", "", "", canonical.ErrConflict
		}
		raw, now = old, item.ReceivedAt
	} else if !os.IsNotExist(err) {
		return "", "", "", err
	} else if err := w.WriteCAS(path, nil, raw, 0600); err != nil {
		return "", "", "", err
	}
	digest := canonical.Hash(raw)
	next := []Event{{Type: "received", At: now, Actor: sender.ID, After: digest, Path: path}}
	if filed != nil {
		next = append(next, Event{Type: "filed", At: time.Now().UTC(), Actor: Local, Before: digest, After: *filed.ResultingSHA256,
			Auto: true, Path: *filed.RelativePath, SHA256: *filed.ResultingSHA256})
	}
	if err := appendEvents(w, id, prefix, next...); err != nil {
		return "", "", "", err
	}
	return id, path, digest, syncState(w)
}

func splitMessage(content string) (string, string, bool) {
	rest, ok := strings.CutPrefix(content, "---\n")
	if !ok {
		return "", content, false
	}
	header, body, ok := strings.Cut(rest, "\n---\n")
	if !ok {
		return "", content, false
	}
	return header, body, true
}

func decodeItem(id, path string, raw []byte) (Item, error) {
	item := Item{ID: id, Path: path}
	header, body, ok := splitMessage(string(raw))
	if !ok {
		return item, fmt.Errorf("invalid inbox message")
	}
	var fields struct {
		From       Sender
		Subject    string
		ReceivedAt time.Time `yaml:"received_at"`
	}
	if err := yaml.Unmarshal([]byte(header), &fields); err != nil {
		return item, err
	}
	if err := yaml.Unmarshal([]byte(header), &item.Metadata); err != nil {
		return item, err
	}
	item.From, item.Subject, item.ReceivedAt, item.Body = fields.From, fields.Subject, fields.ReceivedAt, body
	return item, nil
}

func loadItem(w *canonical.Writer, id string, events []Event) (Item, error) {
	if len(events) == 0 {
		return Item{}, os.ErrNotExist
	}
	path := events[0].Path
	raw, err := w.Read(path)
	if err != nil {
		return Item{}, err
	}
	item, err := decodeItem(id, path, raw)
	item.State, item.Events = project(events), events
	return item, err
}

func (s Store) List() ([]Item, error) {
	return s.list(false)
}

func (s Store) ListTrash() ([]Item, error) {
	return s.list(true)
}

func (s Store) list(trashed bool) ([]Item, error) {
	items := []Item{}
	err := canonical.WithWriter(s.Root, func(w *canonical.Writer) error {
		all, err := allEvents(w)
		if err != nil {
			return err
		}
		if err := writeState(w, all); err != nil {
			return err
		}
		for id, events := range all {
			if project(events).Trashed != trashed {
				continue
			}
			item, err := loadItem(w, id, events)
			if err != nil {
				return err
			}
			item.Body, item.Metadata, item.Events = "", nil, nil
			items = append(items, item)
		}
		return nil
	})
	sort.Slice(items, func(i, j int) bool {
		if items[i].ReceivedAt.Equal(items[j].ReceivedAt) {
			return items[i].ID < items[j].ID
		}
		return items[i].ReceivedAt.After(items[j].ReceivedAt)
	})
	return items, err
}

func (s Store) Read(id string) (Item, error) {
	var item Item
	err := canonical.WithWriter(s.Root, func(w *canonical.Writer) error {
		events, err := recoverReturn(w, id)
		if err != nil {
			return err
		}
		item, err = loadItem(w, id, events)
		return err
	})
	return item, err
}

func (s Store) SetRead(id string, read bool) error {
	return s.change(id, "unread", "read", read)
}

func (s Store) SetTrashed(id string, trashed bool) error {
	return s.change(id, "restored", "trashed", trashed)
}

func (s Store) change(id, off, on string, value bool) error {
	return canonical.WithWriter(s.Root, func(w *canonical.Writer) error {
		if _, err := recoverReturn(w, id); err != nil {
			return err
		}
		events, prefix, err := readEvents(w, id)
		if err != nil {
			return err
		}
		if len(events) == 0 {
			return os.ErrNotExist
		}
		state := project(events)
		if (on == "read" && state.Read == value) || (on == "trashed" && state.Trashed == value) {
			return syncState(w)
		}
		digest, err := w.CurrentHash(events[0].Path)
		if err != nil {
			return err
		}
		if digest == nil {
			return os.ErrNotExist
		}
		kind := off
		if value {
			kind = on
		}
		at := time.Now().UTC()
		previous := state.ReadAt
		if on == "trashed" {
			previous = state.TrashedAt
		}
		if !at.After(previous) {
			at = previous.UTC().Add(time.Nanosecond)
		}
		if err := appendEvents(w, id, prefix, Event{Type: kind, At: at, Actor: Local, Before: *digest, After: *digest}); err != nil {
			return err
		}
		return syncState(w)
	})
}

func (s Store) Return(id string, check func(*canonical.Writer, string) error) (string, error) {
	var path string
	err := canonical.WithWriter(s.Root, func(w *canonical.Writer) error {
		events, err := recoverReturn(w, id)
		if err != nil {
			return err
		}
		if len(events) == 0 {
			return os.ErrNotExist
		}
		for i := len(events) - 1; i >= 0; i-- {
			event := events[i]
			if event.Type == "returned" {
				digest, err := w.CurrentHash(event.Path)
				if err != nil {
					return err
				}
				if digest == nil {
					path = event.Path
				}
				return syncState(w)
			}
			if event.Type != "filed" || !event.Auto {
				continue
			}
			if err := validateTarget(event.Path); err != nil {
				return err
			}
			digest, err := w.CurrentHash(event.Path)
			if err != nil {
				return err
			}
			if digest == nil || *digest != event.SHA256 {
				return canonical.ErrConflict
			}
			if err := check(w, event.Path); err != nil {
				return err
			}
			messageDigest, err := w.CurrentHash(events[0].Path)
			if err != nil {
				return err
			}
			if messageDigest == nil {
				return os.ErrNotExist
			}
			path = event.Path
			pending := Event{Type: "returned", At: time.Now().UTC(), Actor: Local, Path: path, Before: *digest, After: *messageDigest}
			data, err := json.Marshal(pending)
			if err != nil {
				return err
			}
			if err := w.WriteCAS(returnPath(id), nil, data, 0600); err != nil {
				return err
			}
			if err := w.Remove(path); err != nil {
				return err
			}
			if _, err := recoverReturn(w, id); err != nil {
				return err
			}
			return syncState(w)
		}
		return fmt.Errorf("inbox item was not automatically filed")
	})
	return path, err
}

func validateTarget(path string) error {
	if err := ephyoutbox.ValidateContentPath(path); err != nil {
		return err
	}
	if IsPath(path) {
		return fmt.Errorf("invalid inbox filing target")
	}
	return nil
}

func returnPath(id string) string { return storage + "/returns/" + id + ".json" }

func recoverReturn(w *canonical.Writer, id string) ([]Event, error) {
	events, prefix, err := readEvents(w, id)
	if err != nil || len(events) == 0 {
		return events, err
	}
	raw, err := w.Read(returnPath(id))
	if errors.Is(err, os.ErrNotExist) {
		return events, nil
	}
	if err != nil {
		return nil, err
	}
	var event Event
	if err := json.Unmarshal(raw, &event); err != nil {
		return nil, err
	}
	if event.Type != "returned" || validateTarget(event.Path) != nil {
		return nil, fmt.Errorf("invalid inbox return")
	}
	if project(events).Status != "inbox" {
		digest, err := w.CurrentHash(event.Path)
		if err != nil {
			return nil, err
		}
		if digest != nil {
			// The deletion did not finish. A new return must check the target again.
			return events, w.Remove(returnPath(id))
		}
		if err := appendEvents(w, id, prefix, event); err != nil {
			return nil, err
		}
		events = append(events, event)
	}
	return events, w.Remove(returnPath(id))
}

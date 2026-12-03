package inbox

import (
	"os"
	"time"

	"karte/internal/canonical"
)

// SyncState carries only explicit read and trash operations. A zero time means
// no operation has been recorded for that field.
type SyncState struct {
	Read      bool      `json:"read"`
	ReadAt    time.Time `json:"read_at"`
	Trashed   bool      `json:"trashed"`
	TrashedAt time.Time `json:"trashed_at"`
}

type SyncStates map[string]SyncState

// At equal timestamps, true wins so devices converge regardless of merge order.
func newer(at time.Time, value bool, current time.Time, currentValue bool) bool {
	return !at.IsZero() && (at.After(current) || (at.Equal(current) && value && !currentValue))
}

func (states SyncStates) Merge(other SyncStates) {
	for id, incoming := range other {
		if !validID(id) {
			continue
		}
		states.mergeItem(id, incoming)
	}
}

func (states SyncStates) mergeItem(id string, incoming SyncState) {
	state := states[id]
	if newer(incoming.ReadAt, incoming.Read, state.ReadAt, state.Read) {
		state.Read, state.ReadAt = incoming.Read, incoming.ReadAt.UTC()
	}
	if newer(incoming.TrashedAt, incoming.Trashed, state.TrashedAt, state.Trashed) {
		state.Trashed, state.TrashedAt = incoming.Trashed, incoming.TrashedAt.UTC()
	}
	if !state.ReadAt.IsZero() || !state.TrashedAt.IsZero() {
		states[id] = state
	}
}

func operationState(events []Event) SyncState {
	var state SyncState
	for _, event := range events {
		switch event.Type {
		case "read", "unread":
			state.Read, state.ReadAt = event.Type == "read", event.At
		case "trashed", "restored":
			state.Trashed, state.TrashedAt = event.Type == "trashed", event.At
		}
	}
	return state
}

// MergeSyncState applies known items under the same lock as local inbox
// operations. Unknown items stay in the returned snapshot for later syncs.
func (s Store) MergeSyncState(remote SyncStates) (SyncStates, error) {
	merged := make(SyncStates)
	merged.Merge(remote)
	err := canonical.WithWriter(s.Root, func(w *canonical.Writer) error {
		all, err := allEvents(w)
		if err != nil {
			return err
		}
		if err := registerExisting(w, all); err != nil {
			return err
		}
		for id, events := range all {
			local := operationState(events)
			merged.mergeItem(id, local)
			next := merged[id]
			var pending []Event
			if newer(next.ReadAt, next.Read, local.ReadAt, local.Read) {
				pending = append(pending, syncEvent(next.ReadAt, next.Read, "read", "unread"))
			}
			if newer(next.TrashedAt, next.Trashed, local.TrashedAt, local.Trashed) {
				pending = append(pending, syncEvent(next.TrashedAt, next.Trashed, "trashed", "restored"))
			}
			if len(pending) == 0 {
				continue
			}
			digest, err := w.CurrentHash(events[0].Path)
			if err != nil {
				return err
			}
			if digest == nil {
				continue
			}
			for i := range pending {
				pending[i].Before, pending[i].After = *digest, *digest
			}
			_, prefix, err := readEvents(w, id)
			if err != nil {
				return err
			}
			if err := appendEvents(w, id, prefix, pending...); err != nil {
				return err
			}
			all[id] = append(events, pending...)
		}
		return writeState(w, all)
	})
	return merged, err
}

func syncEvent(at time.Time, value bool, on, off string) Event {
	kind := off
	if value {
		kind = on
	}
	return Event{Type: kind, At: at, Actor: "google-sync"}
}

func registerExisting(w *canonical.Writer, all map[string][]Event) error {
	months, err := w.Entries(Directory)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, month := range months {
		if !month.IsDir() {
			continue
		}
		items, err := w.Entries(Directory + "/" + month.Name())
		if err != nil {
			return err
		}
		for _, item := range items {
			id := item.Name()
			if !item.IsDir() || !validID(id) || len(all[id]) > 0 {
				continue
			}
			path := Directory + "/" + month.Name() + "/" + id + "/message.md"
			raw, err := w.Read(path)
			if os.IsNotExist(err) {
				continue
			}
			if err != nil {
				return err
			}
			decoded, err := decodeItem(id, path, raw)
			if err != nil {
				continue
			}
			digest := canonical.Hash(raw)
			at := decoded.ReceivedAt.UTC()
			if at.IsZero() {
				at = time.Now().UTC()
			}
			event := Event{Type: "received", At: at, Actor: decoded.From.ID, After: digest, Path: path}
			if err := appendEvents(w, id, nil, event); err != nil {
				return err
			}
			all[id] = []Event{event}
		}
	}
	return nil
}

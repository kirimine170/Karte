package inbox

import (
	"errors"
	"fmt"
	"path/filepath"
	"time"

	"karte/internal/canonical"
	fm "karte/internal/frontmatter"

	"gopkg.in/yaml.v3"
)

func SaveMessage(w *canonical.Writer, path, content string) error {
	if !IsMessagePath(path) {
		return fmt.Errorf("invalid inbox message path")
	}
	id := filepath.Base(filepath.Dir(path))
	old, err := w.Read(path)
	if err != nil {
		return err
	}
	if content == string(old) {
		return nil
	}
	item, err := decodeItem(id, filepath.ToSlash(path), old)
	if err != nil {
		return err
	}
	fields := make(map[string]any)
	header, body, ok := splitMessage(content)
	if ok {
		if err := yaml.Unmarshal([]byte(header), &fields); err != nil {
			return err
		}
		if fields == nil {
			fields = make(map[string]any)
		}
	}
	// Keep received metadata and document identity while allowing editor settings to change.
	for key, value := range item.Metadata {
		switch key {
		case "title", "tags", "theme", "marp", "printout":
			if _, present := fields[key]; present {
				continue
			}
		}
		fields[key] = value
	}
	formatted, err := fm.FormatDocument(fields, body)
	if err != nil {
		return err
	}
	content = formatted
	before, after := canonical.Hash(old), canonical.Hash([]byte(content))
	if before == after {
		return nil
	}
	events, prefix, err := readEvents(w, id)
	if err != nil {
		return err
	}
	var pending []Event
	if len(events) == 0 {
		pending = append(pending, receivedEvent(item, before))
	} else if events[0].Path != item.Path {
		return fmt.Errorf("inbox message path does not match history")
	}
	mode, err := w.Permissions(path)
	if err != nil {
		return err
	}
	if err := w.WriteCAS(path, &before, []byte(content), mode); err != nil {
		return err
	}
	pending = append(pending, Event{Type: "edited", At: time.Now().UTC(), Actor: Local, Before: before, After: after})
	if err := appendEvents(w, id, prefix, pending...); err != nil {
		return errors.Join(err, w.WriteCAS(path, &after, old, mode))
	}
	return nil
}

func receivedEvent(item Item, digest string) Event {
	at := item.ReceivedAt.UTC()
	if at.IsZero() {
		at = time.Now().UTC()
	}
	return Event{Type: "received", At: at, Actor: item.From.ID, After: digest, Path: item.Path}
}

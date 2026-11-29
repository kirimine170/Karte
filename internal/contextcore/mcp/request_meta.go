package mcp

import (
	"encoding/json"
	"errors"
	"maps"
	"net/http"
	"os"
	"slices"
	"time"

	"karte/internal/canonical"
	"karte/internal/decisionlog"
)

const maxRequestMeta = 1 << 20

type clientMeta struct {
	Name    string `json:"name"`
	Version string `json:"version"`
}

type requestMeta struct {
	At      string      `json:"at"`
	Headers []string    `json:"header_names"`
	Method  string      `json:"method"`
	Tool    string      `json:"tool,omitempty"`
	Client  *clientMeta `json:"client_info,omitempty"`
}

func logRequestMeta(root string, headers http.Header, body []byte) error {
	meta := requestMeta{
		At: time.Now().UTC().Format(time.RFC3339Nano), Headers: slices.Sorted(maps.Keys(headers)),
	}
	var envelope request
	if json.Unmarshal(body, &envelope) == nil {
		meta.Method = metaString(envelope.Method)
		switch envelope.Method {
		case "tools/call":
			var params struct {
				Name string `json:"name"`
			}
			if json.Unmarshal(envelope.Params, &params) == nil {
				meta.Tool = metaString(params.Name)
			}
		case "initialize":
			var params struct {
				Client *clientMeta `json:"clientInfo"`
			}
			if json.Unmarshal(envelope.Params, &params) == nil && params.Client != nil {
				meta.Client = &clientMeta{Name: metaString(params.Client.Name), Version: metaString(params.Client.Version)}
			}
		}
	}
	line, err := json.Marshal(meta)
	if err != nil {
		return err
	}
	return canonical.WithWriter(root, func(w *canonical.Writer) error {
		path := decisionlog.RequestMetaPath
		raw, err := w.ReadLimit(path, maxRequestMeta)
		var expected *string
		if err == nil {
			hash := canonical.Hash(raw)
			expected = &hash
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
		if len(raw)+len(line)+1 > maxRequestMeta {
			return nil
		}
		return w.WriteCAS(path, expected, append(append(raw, line...), '\n'), 0600)
	})
}

func metaString(value string) string {
	count := 0
	for i := range value {
		if count == 128 {
			return value[:i]
		}
		count++
	}
	return value
}

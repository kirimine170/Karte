package mcp

import (
	"bytes"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"karte/internal/decisionlog"
)

func TestWorkerParity(t *testing.T) {
	repo := filepath.Join("..", "..", "..")
	worker := filepath.Join(repo, "workers", "karte-mcp")
	root := t.TempDir()
	fixed := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
	for _, source := range []string{
		filepath.Join(repo, "scripts", "unix", "testdata", "synthetic-workspace"),
		filepath.Join(worker, "test", "fixtures", "workspace"),
	} {
		err := fs.WalkDir(os.DirFS(source), ".", func(path string, entry fs.DirEntry, err error) error {
			if err != nil {
				return err
			}
			dest := filepath.Join(root, filepath.FromSlash(path))
			if entry.IsDir() {
				return os.MkdirAll(dest, 0700)
			}
			data, err := os.ReadFile(filepath.Join(source, filepath.FromSlash(path)))
			if err != nil {
				return err
			}
			if err := os.WriteFile(dest, data, 0600); err != nil {
				return err
			}
			return os.Chtimes(dest, fixed, fixed)
		})
		if err != nil {
			t.Fatal(err)
		}
	}

	golden := filepath.Join(worker, "test", "golden")
	input, err := os.ReadFile(filepath.Join(golden, "queries.json"))
	if err != nil {
		t.Fatal(err)
	}
	var queries []struct {
		Agent     string          `json:"agent"`
		Name      string          `json:"name"`
		Arguments json.RawMessage `json:"arguments"`
	}
	if err := json.Unmarshal(input, &queries); err != nil {
		t.Fatal(err)
	}
	handler := agentHTTPHandlerWithContext(root, true)
	tokens := make(map[string]string)
	var results []any
	for i, query := range queries {
		if tokens[query.Agent] == "" {
			token, err := decisionlog.IssueAgentToken(root, query.Agent)
			if err != nil {
				t.Fatal(err)
			}
			tokens[query.Agent] = token
		}
		input := mcpLine(t, "worker-parity", "tools/call", map[string]any{"name": query.Name, "arguments": query.Arguments})
		request := httptest.NewRequest(http.MethodPost, "/mcp", bytes.NewBufferString(input))
		request.Header.Set("Authorization", "Bearer "+tokens[query.Agent])
		request.Header.Set("Content-Type", "application/json")
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		var reply struct {
			Error  *rpcError
			Result struct {
				IsError bool
				Content []struct{ Type, Text string }
			}
		}
		if response.Code != 200 || json.Unmarshal(response.Body.Bytes(), &reply) != nil ||
			reply.Error != nil || len(reply.Result.Content) != 1 || reply.Result.Content[0].Type != "text" {
			t.Fatalf("query %d returned HTTP %d: %s", i, response.Code, response.Body.String())
		}
		var payload any
		text := reply.Result.Content[0].Text
		if reply.Result.IsError {
			payload = text
		} else if err := json.Unmarshal([]byte(text), &payload); err != nil {
			t.Fatal(err)
		}
		results = append(results, map[string]any{"isError": reply.Result.IsError, "payload": payload})
	}
	actual, err := json.MarshalIndent(results, "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	actual = append(actual, '\n')
	path := filepath.Join(golden, "results.json")
	if os.Getenv("UPDATE_WORKER_GOLDEN") == "1" {
		if err := os.WriteFile(path, actual, 0644); err != nil {
			t.Fatal(err)
		}
		return
	}
	expected, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(expected, actual) {
		t.Fatal("Go MCP results differ from the Worker golden file")
	}
}

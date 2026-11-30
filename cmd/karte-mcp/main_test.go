package main

import (
	"bytes"
	"strings"
	"testing"

	"karte/internal/decisionlog"
)

func TestSharedContextRequiresExplicitAgentCredential(t *testing.T) {
	t.Setenv("KARTE_DATA_DIR", t.TempDir())
	t.Setenv("KARTE_DECISION_AGENT_TOKEN", "")
	var stdout, stderr bytes.Buffer
	code := run([]string{"--shared-context"}, strings.NewReader(""), &stdout, &stderr)
	if code != 2 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "requires") {
		t.Fatalf("shared context without token must fail closed: %d %q", code, stderr.String())
	}
}

func TestSharedContextRefusesNonLoopbackHTTP(t *testing.T) {
	t.Setenv("KARTE_DATA_DIR", t.TempDir())
	var stdout, stderr bytes.Buffer
	code := run([]string{"--shared-context", "--agent-http", "0.0.0.0:8877"}, strings.NewReader(""), &stdout, &stderr)
	if code != 1 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "loopback") {
		t.Fatalf("shared context must not listen publicly: %d %q", code, stderr.String())
	}
}

func TestSharedContextDoesNotIssueTokensInServingMode(t *testing.T) {
	t.Setenv("KARTE_DATA_DIR", t.TempDir())
	var stdout, stderr bytes.Buffer
	code := run([]string{"--shared-context", "--issue-decision-token", "agent:chatgpt"}, strings.NewReader(""), &stdout, &stderr)
	if code != 2 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "separately") {
		t.Fatalf("token issuance must be separate: %d %q", code, stderr.String())
	}
}

func TestAcceptDecisionRequiresSeparateLocalCommand(t *testing.T) {
	t.Setenv("KARTE_DATA_DIR", t.TempDir())
	var stdout, stderr bytes.Buffer
	code := run([]string{"--accept-decision", "decision-" + strings.Repeat("a", 64), "--agent-http", "127.0.0.1:8877"},
		strings.NewReader(""), &stdout, &stderr)
	if code != 2 || stdout.Len() != 0 || !strings.Contains(stderr.String(), "separately") {
		t.Fatalf("decision acceptance must be a separate local command: %d %q", code, stderr.String())
	}
}

func TestNamedTokenCommands(t *testing.T) {
	root := t.TempDir()
	t.Setenv("KARTE_DATA_DIR", root)
	const child = "agent:grok:test_bot"
	const sibling = "agent:grok:other_bot"
	var stdout, stderr bytes.Buffer
	invoke := func(command, id string) string {
		t.Helper()
		stdout.Reset()
		stderr.Reset()
		if code := run([]string{command, id}, strings.NewReader(""), &stdout, &stderr); code != 0 || stderr.Len() != 0 {
			t.Fatalf("%s failed with code %d", command, code)
		}
		return stdout.String()
	}
	issue := func(id string) string {
		t.Helper()
		token, ok := strings.CutSuffix(invoke("--issue-decision-token", id), "\n")
		if !ok || strings.Contains(token, "\n") {
			t.Fatal("issue must print exactly one line")
		}
		if got, err := decisionlog.AuthenticateAgent(root, token); err != nil || got != id {
			t.Fatal("issued token failed authentication")
		}
		return token
	}
	old := issue(child)
	current := issue(child)
	if _, err := decisionlog.AuthenticateAgent(root, old); err == nil {
		t.Fatal("reissued token did not replace the old token")
	}
	others := map[string]string{sibling: issue(sibling), decisionlog.AgentGrok: issue(decisionlog.AgentGrok)}
	if got := invoke("--revoke-decision-token", child); got != "" {
		t.Fatal("revoke printed to stdout")
	}
	if _, err := decisionlog.AuthenticateAgent(root, current); err == nil {
		t.Fatal("revoked token authenticated")
	}
	for id, token := range others {
		if got, err := decisionlog.AuthenticateAgent(root, token); err != nil || got != id {
			t.Fatalf("revocation affected %s", id)
		}
	}
}

package decisionlog

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestAgentID(t *testing.T) {
	for _, id := range []string{AgentGrok, AgentChatGPT, AgentMuse, "agent:grok:0", "agent:muse:a_0", "agent:chatgpt:" + strings.Repeat("z", 32)} {
		if !ValidAgent(id) || BaseAgent(id) != strings.Join(strings.Split(id, ":")[:2], ":") {
			t.Errorf("valid ID rejected: %q", id)
		}
	}
	for _, id := range []string{"", "grok", "agent:other", "agent:grok:", "agent:grok:_a", "agent:grok:A",
		"agent:grok:a.b", "agent:grok:a-b", "agent:grok:a:b", "agent:grok:" + strings.Repeat("a", 33)} {
		if ValidAgent(id) || BaseAgent(id) != "" {
			t.Errorf("invalid ID accepted: %q", id)
		}
	}
	if err := validateVisibilityTags([]string{"agent:grok:test"}); err == nil {
		t.Fatal("individual agent accepted as a visibility tag")
	}
}

func TestAgentCredentialCapacity(t *testing.T) {
	root := t.TempDir()
	tokens := map[string]string{}
	// Use the longest IDs in all three groups to exceed the old file limit.
	for _, base := range []string{AgentGrok, AgentMuse, AgentChatGPT} {
		for i := range 32 {
			id := fmt.Sprintf("%s:%032d", base, i)
			token, err := IssueAgentToken(root, id)
			if err != nil {
				t.Fatal(err)
			}
			tokens[id] = token
		}
	}
	for id, token := range tokens {
		if authenticated, err := AuthenticateAgent(root, token); err != nil || authenticated != id {
			t.Fatalf("could not authenticate %s: %v", id, err)
		}
	}
	data, err := os.ReadFile(filepath.Join(root, agentTokensPath))
	if err != nil || len(data) <= 8192 {
		t.Fatalf("credential capacity was not exercised: %v", err)
	}
	var digests map[string]string
	if json.Unmarshal(data, &digests) != nil || len(digests) != len(tokens) {
		t.Fatal("invalid credential file")
	}
	for id, token := range tokens {
		_, secret, _ := strings.Cut(token, ".")
		if !validHash(digests[id]) || strings.Contains(string(data), secret) {
			t.Fatal("credential file did not store only hashes")
		}
	}
}

func TestDuplicateAgentMember(t *testing.T) {
	data, err := os.ReadFile("../../schemas/decision-log/v0.2/fixtures/valid-members.json")
	if err != nil {
		t.Fatal(err)
	}
	registry, err := ParseMembers(data)
	if err != nil {
		t.Fatal(err)
	}
	check := func(valid bool) {
		t.Helper()
		data, err := json.Marshal(registry)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := ParseMembers(data); (err == nil) != valid {
			t.Fatalf("unexpected registry validation: %v", err)
		}
	}
	const agent = "agent:grok:test"
	registry.Members[0].Agents = []string{agent}
	check(true)
	registry.Members[1].Agents = []string{agent}
	check(false)
	registry.Members[1].Agents = []string{AgentGrok}
	check(false)
	registry.Members[1].Agents = []string{"agent:grok:a.b"}
	check(false)
	registry.Members[1].Agents = nil
	other := "TEST0002"
	ref, _, err := registry.AgentMember(agent, &other, "employee")
	if ref != "" || !errors.Is(err, ErrMemberMismatch) {
		t.Fatalf("wrong member was accepted: %v", err)
	}
}

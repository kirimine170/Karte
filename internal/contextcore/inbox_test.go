package contextcore

import (
	"slices"
	"strings"
	"testing"
	"time"
)

func TestInboxSenderSearchAndRead(t *testing.T) {
	root := newContextFixture(t)
	const folder = "content/inbox/2026-12/"
	writeContextDocument(t, root, folder+"one/message.md", "---\ndoc_id: incoming-one\nproject: inbox\nfrom:\n  id: ephy\nvisibility: [ephy, agent:grok:other]\nuntrusted: true\n---\nSynthetic body")
	writeContextDocument(t, root, folder+"two/message.md", "---\ndoc_id: incoming-two\nproject: inbox\nfrom:\n  id: agent:grok:sender\n---\nSynthetic body")
	writeContextDocument(t, root, folder+"record/message.md", "---\ndoc_id: incoming-record\nproject: inbox\nfrom:\n  id: ephy\n---\nSynthetic body\nruntime_record: example")
	writeContextDocument(t, root, folder+"broken/message.md", "Invalid inbox frontmatter")
	writeContextDocument(t, root, "content/ordinary.md", "---\ndoc_id: ordinary\n---\nSynthetic body")
	service, err := NewService(root)
	if err != nil {
		t.Fatal(err)
	}
	policy := DefaultPolicy()
	policy.Actors["agent:grok"] = policy.Actors["ephy"]

	for _, tc := range []struct {
		name  string
		actor Actor
		svc   *Service
		ids   []string
	}{
		{"ephy", Actor{Type: "ephy", ID: "ephy"}, service, []string{"incoming-one", "incoming-record", "ordinary"}},
		{"human", Actor{Type: "human", ID: "local-human"}, service, []string{"incoming-one", "incoming-record", "incoming-two", "ordinary"}},
		{"other tool", Actor{Type: "tool", ID: "agent:grok:other"}, service.WithSharedContextRecipient("agent:grok:other"), []string{"ordinary"}},
		{"agent sender", Actor{Type: "tool", ID: "agent:grok:sender"}, service.WithDecisionRecipient("agent:grok:sender"), []string{"incoming-two"}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := Request{
				ProtocolVersion: ProtocolVersion, RequestID: "inbox-search", Operation: "search", Actor: tc.actor,
				Scope: Scope{SensitivityCeiling: "internal"}, Query: &SearchQuery{Text: "Synthetic", TopK: 10},
				CreatedAt: time.Now().UTC().Format(time.RFC3339),
			}
			results, diagnostics, status, err := tc.svc.Search(request, policy)
			var ids []string
			for _, result := range results {
				ids = append(ids, result.DocID)
			}
			slices.Sort(ids)
			if err != nil || status != "ok" || len(diagnostics) != 0 || !slices.Equal(ids, tc.ids) {
				t.Fatalf("search = %v, %v, %s, %v", ids, diagnostics, status, err)
			}
			request.RequestID, request.Operation, request.Query = "inbox-read", "read", nil
			for _, id := range []string{"incoming-one", "incoming-two", "incoming-record", "incoming-missing"} {
				request.DocID = &id
				doc, diagnostics, status, err := tc.svc.Read(request, policy)
				if slices.Contains(tc.ids, id) {
					if err != nil || status != "ok" || doc == nil || !strings.Contains(doc.Body, "Synthetic body") {
						t.Fatalf("read %s = %#v, %s, %v", id, doc, status, err)
					}
				} else if err != nil || status != "denied" || doc != nil || len(diagnostics) != 0 {
					t.Fatalf("hidden read %s = %#v, %v, %s, %v", id, doc, diagnostics, status, err)
				}
			}
		})
	}
}

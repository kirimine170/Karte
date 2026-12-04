package graph

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"karte/internal/decisionlog"
	"karte/internal/frontmatter"
	gitvcs "karte/internal/git"
)

func TestExtractLinks(t *testing.T) {
	content := "[[note|label]]\n[details](../details.md)\n![photo](assets/picture.webp)\n> [[quote.md]]\n[site](https://example.test/)"
	want := []LinkInfo{
		{Target: "note.md", Kind: "wikilink"},
		{Target: "quote.md", Kind: "wikilink"},
		{Target: "../details.md", Kind: "markdown_link"},
		{Target: "assets/picture.webp", Kind: "img"},
		{Target: "quote.md", Kind: "quote"},
	}
	if got := (Service{}).ExtractLinks(content); !reflect.DeepEqual(got, want) {
		t.Fatalf("ExtractLinks() = %+v, want %+v", got, want)
	}
}

func TestResolveLinkTarget(t *testing.T) {
	s := Service{DataDir: t.TempDir()}
	link := LinkInfo{Target: "../details.md", Kind: "markdown_link"}
	if got := s.ResolveLinkTarget(link, "content/nested/source.md"); got != "doc:/details.md" {
		t.Fatalf("ResolveLinkTarget() = %q, want doc:/details.md", got)
	}
}

func TestGraphResolvesTargetHashByDocID(t *testing.T) {
	s := testService(t)
	writeFixture(t, s.DataDir, "content/source.md", "[reference](old/target.md)\n")
	writeFixture(t, s.DataDir, "legacy/target.md", "---\ndoc_id: target-id\n---\n# Old\n")
	current := "# Current\n"
	writeFixture(t, s.DataDir, "content/current.md", current)
	writeFixture(t, s.DataDir, ".mdsys/doc_map.json", `{"target-id":"content/current.md"}`)
	if err := os.Symlink(filepath.Join(s.DataDir, "legacy"), filepath.Join(s.DataDir, "content", "old")); err != nil {
		t.Fatal(err)
	}

	// The old target remains readable through the alias, but Walk does not
	// enumerate it. The persisted hash matches the current path in the map.
	oldEdge := GraphEdge{
		ID:         "e_doc:_source.md_doc:_old_target.md",
		TargetHash: gitvcs.CalculateHash(current),
	}
	data, err := json.Marshal([]GraphEdge{oldEdge})
	if err != nil {
		t.Fatal(err)
	}
	writeFixture(t, s.DataDir, ".mdsys/links.json", string(data))

	result, err := s.GetGraphData()
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Edges) != 1 {
		t.Fatalf("unexpected edges: %+v", result.Edges)
	}
	edge := result.Edges[0]
	if edge.TargetDocID != "target-id" || edge.TargetUpdated || edge.TargetHash != oldEdge.TargetHash {
		t.Fatalf("expected the current hash from doc_map.json to match: %+v", edge)
	}
}

func TestUpdateLinkToLatest(t *testing.T) {
	s := testService(t)
	const target = "# Target"
	writeFixture(t, s.DataDir, "content/target.md", target)
	const linksPath = ".mdsys/links.json"
	writeFixture(t, s.DataDir, linksPath, `[
		{"id":"other","sourceDocId":"other-id","targetDocId":"target-id","toVersionMode":"pinned"},
		{"id":"match","sourceDocId":"source-id","targetDocId":"target-id","target":"doc:/target.md","toVersionMode":"pinned","targetUpdated":true}
	]`)

	if err := s.UpdateLinkToLatest("source-id", "target-id"); err != nil {
		t.Fatal(err)
	}
	data, err := os.ReadFile(filepath.Join(s.DataDir, linksPath))
	if err != nil {
		t.Fatal(err)
	}
	var edges []GraphEdge
	if err := json.Unmarshal(data, &edges); err != nil {
		t.Fatal(err)
	}
	if len(edges) != 2 || edges[0].ID != "other" || edges[0].ToVersionMode != "pinned" {
		t.Fatalf("unexpected persisted edges: %+v", edges)
	}
	hash := gitvcs.CalculateHash(target)
	if edge := edges[1]; edge.ID != "match" || edge.ToVersionMode != "latest" ||
		edge.TargetUpdated || edge.TargetHash != hash || edge.ToVersionID != hash {
		t.Fatalf("link was not updated to the current target version: %+v", edge)
	}
}

func TestGraphExcludesDecisionPaths(t *testing.T) {
	s := testService(t)
	decision := decisionlog.Path("example")
	writeFixture(t, s.DataDir, decision, "# Example\n")
	writeFixture(t, s.DataDir, "content/source.md",
		"[direct](.decision-log/example.md)\n[encoded](%2edecision-log/example.md)\n")
	result, err := s.GetGraphData()
	if err != nil {
		t.Fatal(err)
	}
	if len(result.Edges) != 0 || len(result.Nodes) != 1 || result.Nodes[0].ID != "doc:/source.md" {
		t.Fatalf("unexpected graph: %+v", result)
	}
}

func testService(t *testing.T) Service {
	t.Helper()
	return Service{
		DataDir: t.TempDir(),
		EnsureDocID: func(content string) (string, string, error) {
			fm, _ := frontmatter.ParseFrontMatter(content)
			if fm != nil {
				return content, fm.DocID, nil
			}
			return content, "", nil
		},
	}
}

func writeFixture(t *testing.T, root, relative, content string) {
	t.Helper()
	path := filepath.Join(root, relative)
	if err := os.MkdirAll(filepath.Dir(path), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0600); err != nil {
		t.Fatal(err)
	}
}

func TestGraphDoesNotAssignDocIDInSharedMirror(t *testing.T) {
	s := testService(t)
	s.EnsureDocID = func(content string) (string, string, error) {
		return "---\ndoc_id: generated\n---\n" + content, "generated", nil
	}
	writeFixture(t, s.DataDir, "content/shared/team/note.md", "plain\n")
	writeFixture(t, s.DataDir, "content/personal.md", "plain\n")
	writeFixture(t, s.DataDir, "content/shared/team/known.md", "---\ndoc_id: existing\n---\nbody\n")
	result, err := s.GetGraphData()
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, node := range result.Nodes {
		if node.ID == "doc:/shared/team/known.md" {
			found = true
			if node.DocID != "existing" {
				t.Fatalf("shared doc_id was dropped: %+v", node)
			}
		}
	}
	if !found {
		t.Fatal("shared document missing from graph")
	}
	shared, _ := os.ReadFile(filepath.Join(s.DataDir, "content/shared/team/note.md"))
	personal, _ := os.ReadFile(filepath.Join(s.DataDir, "content/personal.md"))
	if string(shared) != "plain\n" || !strings.Contains(string(personal), "doc_id: generated") {
		t.Fatalf("shared=%q personal=%q", shared, personal)
	}
}

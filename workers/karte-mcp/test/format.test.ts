import { expect, test } from "vitest";
import { formatDocument, formatFrontMatter } from "../src/sync/format";

test("matches the desktop formatter for a Worker note", () => {
  const got = formatDocument({
    actor: "agent:dev",
    author: "開発室",
    author_id: "KT-0004",
    created_at: "2026-12-03T06:00:00Z",
    doc_id: "note-KT-0004:example",
    kind: "note",
    project: "agents",
    provenance: { actor: "agent:dev", type: "canonical" },
    self_declared: true,
    sensitivity: "internal",
    tags: ["inbox", "template"],
    title: "テンプレート",
    updated_at: "2026-12-03T07:00:00Z",
  }, "本文です．\n");
  expect(got).toBe(
    "---\n" +
    "title: \"テンプレート\"\n" +
    "tags: \"inbox, template\"\n" +
    "doc_id: \"note-KT-0004:example\"\n" +
    "printout: \"infinite\"\n" +
    "actor: \"agent:dev\"\n" +
    "author: \"開発室\"\n" +
    "author_id: \"KT-0004\"\n" +
    "created_at: \"2026-12-03T06:00:00Z\"\n" +
    "kind: \"note\"\n" +
    "project: \"agents\"\n" +
    "provenance:\n" +
    "    actor: agent:dev\n" +
    "    type: canonical\n" +
    "self_declared: true\n" +
    "sensitivity: \"internal\"\n" +
    "updated_at: \"2026-12-03T07:00:00Z\"\n" +
    "---\n" +
    "本文です．\n",
  );
});

test("keeps the same text on a second format", () => {
  const first = formatFrontMatter({
    title: "安定した保存",
    tags: ["one", "two", "one"],
    theme: "default",
    marp: true,
    doc_id: "note-KT-0004:stable",
    kind: "note",
    project: "agents",
    zeta: "last",
    alpha: "first",
    author: 'she said "hi"',
    provenance: { type: "canonical", actor: "agent:dev" },
  });
  const second = formatFrontMatter({
    title: "安定した保存",
    tags: "one, two",
    theme: "default",
    marp: true,
    doc_id: "note-KT-0004:stable",
    kind: "note",
    project: "agents",
    zeta: "last",
    alpha: "first",
    author: 'she said "hi"',
    provenance: { actor: "agent:dev", type: "canonical" },
  });
  expect(second).toBe(first);
  expect(first).toContain("alpha: \"first\"");
  expect(first.indexOf("alpha:")).toBeLessThan(first.indexOf("zeta:"));
  expect(first).toContain("marp: true");
});

test("round-trips quotes, newlines and backslashes", () => {
  const title = "[list] foo:\"bar\"\n---\n次の行";
  const author = "author:\"quote\" # 'alias' \\n";
  const got = formatDocument({
    title,
    doc_id: "doc:quote",
    author,
    tags: ["foo:\"bar\"", "[list] \\n"],
  }, "body\n");
  expect(got).toContain("printout: \"infinite\"");
  expect(got).toContain("\\n---\\n");
  const second = formatDocument({
    title,
    doc_id: "doc:quote",
    author,
    tags: "foo:\"bar\", [list] \\n",
  }, "body\n");
  expect(second).toBe(got);
});

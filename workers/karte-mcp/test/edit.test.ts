import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { beforeEach, expect, test, vi } from "vitest";
import { folderMime, type DriveFile } from "../src/drive/access";
import { connectDrive } from "../src/drive/connect";
import { mcp } from "../src/mcp";
import { decode, encode, sha256, type Env } from "../src/shared";
import { frontmatter } from "../src/sync/document";
import { formatDocument } from "../src/sync/format";

vi.mock("../src/drive/connect", () => ({ connectDrive: vi.fn() }));

const env = bindings as Env & { DOC_MIGRATIONS: D1Migration[]; AUDIT_MIGRATIONS: D1Migration[] };
const actor = "agent:grok:synthetic";
const member = "KT-9001";
const docID = `note-${member}:synthetic`;
const reason = '確定した内容を反映した。\n設定を tag:"確定" にした。';
const header = {
  doc_id: docID, title: "表題の語", author: "合成メンバー", author_id: member, project: "agents", kind: "note",
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-02T00:00:00Z", sensitivity: "internal", tags: ["note", "会議"],
};

async function policy(overrides = {}) {
  const actors = { [actor]: {
    capabilities: ["read", "search", "write"], projects: ["agents"], sensitivity_ceiling: "internal", ...overrides,
  } };
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'")
    .bind(JSON.stringify({ protocol_version: "1.0", actors })).run();
}

beforeEach(async () => {
  await reset();
  vi.resetAllMocks();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS);
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS);
  await policy();
  await env.DB.prepare("INSERT INTO agent_tokens VALUES (?, ?, ?, NULL, ?)")
    .bind(actor, await sha256(new Uint8Array(32)), "2026-01-02T03:04:05Z", member).run();
});

async function rpc<T>(method: string, params?: object) {
  const response = await mcp(new Request("https://worker.test/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer " + actor + "." + "A".repeat(43), "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), { ...env, DRIVE_ROOT_FOLDER_ID: "root" });
  expect(response.status).toBe(200);
  return (await response.json<{ result: T }>()).result;
}

async function call(name: string, args: object) {
  const result = await rpc<{ isError?: boolean; content: { text: string }[] }>("tools/call", { name, arguments: args });
  return { failed: result.isError ?? false, payload: JSON.parse(result.content[0].text) };
}

async function mockDrive(source: string, directory = "notes", name = "synthetic.md") {
  const folders: DriveFile[] = ["root", "agents", member, directory].map((name, i, names) => ({
    id: name, name, mimeType: folderMime, parents: i ? [names[i - 1]] : [],
  }));
  let bytes = encode(source).buffer;
  const file: DriveFile = {
    id: "file", name, parents: [directory], mimeType: "text/markdown",
    size: String(bytes.byteLength), version: "1", md5Checksum: "revision-1",
  };
  const unexpected = async () => { throw new Error("unexpected Drive request"); };
  const update = vi.fn(async (_id: string, edited: ArrayBuffer) => {
    bytes = edited;
    Object.assign(file, { size: String(bytes.byteLength), version: "2", md5Checksum: "revision-2" });
    return { ...file };
  });
  vi.mocked(connectDrive).mockReturnValue({
    file: async id => ({ ...[file, ...folders].find(entry => entry.id === id)! }),
    namedChildren: async (parent, name) => ({
      files: [...folders, file].filter(entry => entry.parents?.includes(parent) && entry.name === name).map(entry => ({ ...entry })),
    }),
    download: async () => bytes,
    updateMarkdown: update,
    createMarkdown: unexpected, startToken: unexpected, children: unexpected, changes: unexpected, createFolder: unexpected,
  });
  return { update, stored: () => decode(bytes), hash: await sha256(bytes) };
}

async function fixture(body: string, overrides = {}) {
  const source = formatDocument({ ...header, ...overrides }, body);
  const drive = await mockDrive(source);
  const args = { member_id: member, doc_id: docID, base_sha256: drive.hash, change_summary: reason };
  return { ...drive, source, args, edit: (override: object) => call("karte_edit", { ...args, ...override }) };
}

test("lists edit with the write capability and requires exactly one edit", async () => {
  const list = () => rpc<{ tools: unknown[] }>("tools/list");
  expect((await list()).tools).toContainEqual(expect.objectContaining({
    name: "karte_edit",
    annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
    inputSchema: expect.objectContaining({
      required: ["member_id", "doc_id", "base_sha256", "change_summary"],
      oneOf: [{ required: ["replace_section"] }, { required: ["replace_text"] }],
    }),
  }));
  const note = await fixture("前の本文");
  for (const args of [
    {},
    { replace_text: { old: "前", new: "" }, replace_section: { heading: "## 決定", content: "" } },
    { replace_text: { old: "", new: "" } },
    { replace_text: { old: "前" } },
    { replace_section: { heading: "## 決定\n## 次", content: "更新" } },
    { replace_section: { heading: "## 決定", content: "", title: "更新" } },
    { replace_text: { old: "前", new: "" }, change_summary: undefined },
    { replace_text: { old: "前", new: "" }, base_sha256: undefined },
    { replace_text: { old: "前", new: "" }, change_summary: "文".repeat(501) },
    { replace_text: { old: "前", new: "" }, doc_id: `note-${member}:../synthetic` },
    { replace_text: { old: "前", new: "" }, doc_id: `report-${member}-2027-02-29` },
  ]) {
    expect(await note.edit(args)).toMatchObject({ failed: true, payload: { code: "invalid_arguments" } });
  }
  expect(note.stored()).toBe(note.source);
  expect(connectDrive).not.toHaveBeenCalled();
  await policy({ capabilities: ["read"] });
  expect((await list()).tools.map(tool => (tool as { name: string }).name)).toEqual(["karte_read", "karte_history"]);
});

test.each([
  ["## 決定\n前\n## 次\n残す\n", "## 決定\n更新\n## 次\n残す\n"],
  ["## 前\n残す\n## 決定\n前", "## 前\n残す\n## 決定\n更新"],
  ["## 決定", "## 決定\n更新"],
  ["# 表題\n\n## 決定\n\n前\n### 詳細\n古い\n\n# 次\n\n残す\n",
    "# 表題\n\n## 決定\n\n更新\n\n# 次\n\n残す\n"],
  ["`".repeat(4) + "\n## 決定\n" + "`".repeat(3) + "\n## 決定\n" + "`".repeat(4) +
    "\n~~~md\n## 決定\n~~~\n## 決定\n~~~\n# 中\n~~~\n### 詳細\n前\n## 次\n残す\n",
    "`".repeat(4) + "\n## 決定\n" + "`".repeat(3) + "\n## 決定\n" + "`".repeat(4) +
    "\n~~~md\n## 決定\n~~~\n## 決定\n更新\n## 次\n残す\n"],
  ["\r\n## 決定\r\n\r\n前\r\n\r\n## 次\r\n残す\r\n",
    "\r\n## 決定\r\n\r\n更新\r\n\r\n## 次\r\n残す\r\n"],
])("replaces a section and preserves surrounding lines in %j", async (body, expected) => {
  const note = await fixture(body);
  expect(await note.edit({ replace_section: { heading: "## 決定", content: "更新" } }))
    .toMatchObject({ failed: false, payload: { action: "edited" } });
  expect(frontmatter(note.stored())?.rawBody).toBe(expected);
});

test.each([
  ["## 決定\n本文\n## 決定\n別の本文", { replace_section: { heading: "## 決定", content: "更新" } }, 2],
  ["~~~\n## 決定\n~~~\n", { replace_section: { heading: "## 決定", content: "更新" } }, 0],
  ["本文", { replace_text: { old: "表題の語", new: "更新" } }, 0],
  ["文と文", { replace_text: { old: "文", new: "更新" } }, 2],
  ["aaa", { replace_text: { old: "aa", new: "更新" } }, 2],
] as const)("rejects nonunique matches in %j", async (body, args, count) => {
  const note = await fixture(body);
  expect(await note.edit(args)).toEqual({
    failed: true, payload: { status: "invalid", code: count ? "edit_ambiguous" : "edit_no_match", reason: `一致は${count}件です。` },
  });
  expect(note.update).not.toHaveBeenCalled();
  expect(note.stored()).toBe(note.source);
});

test.each(["", "字".repeat(90_000), "---\ntitle: fake\n---\n本文"])("rejects an invalid resulting body", async replacement => {
  const note = await fixture("本文");
  expect(await note.edit({ replace_text: { old: "本文", new: replacement } }))
    .toMatchObject({ failed: true, payload: { code: "invalid_arguments" } });
  expect(note.stored()).toBe(note.source);
});

test("returns the current hash on a stale edit before applying the replacement", async () => {
  const note = await fixture("本文");
  expect(await note.edit({ base_sha256: "0".repeat(64), replace_text: { old: "無い語", new: "" } })).toEqual({
    failed: true, payload: { status: "conflict", code: "conflict", sha256: note.hash },
  });
  expect(note.stored()).toBe(note.source);
});

test.each([
  ["no write capability", { capabilities: ["read"] }, {}, {}, false, "unauthorized"],
  ["token member mismatch", {}, {}, { doc_id: "note-KT-9002:synthetic", member_id: "KT-9002" }, false, "member_mismatch"],
  ["document member mismatch", {}, {}, { member_id: "KT-9002" }, false, "member_mismatch"],
  ["unlinked KTO member", {}, {}, { doc_id: "note-KTO-9002:synthetic", member_id: "KTO-9002" }, false, "member_mismatch"],
  ["another author", {}, { author_id: "KT-9002" }, {}, false, "unauthorized"],
  ["denied tag", { denied_tags: ["会議"] }, {}, {}, false, "unauthorized"],
  ["missing allowed tag", { allowed_tags: ["公開"] }, {}, {}, false, "unauthorized"],
  ["sensitivity outside policy", { sensitivity_ceiling: "public" }, {}, {}, false, "unauthorized"],
  ["member missing from roster", {}, {}, {}, true, "unknown_member"],
] as const)("keeps the file unchanged with %s", async (_label, grant, metadata, args, roster, code) => {
  await policy(grant);
  if (roster) await env.DB.prepare("INSERT INTO config (key, value) VALUES ('members', ?)").bind('["KT-9002"]').run();
  const note = await fixture("本文", metadata);
  expect(await note.edit({ ...args, replace_text: { old: "本文", new: "更新" } }))
    .toMatchObject({ failed: true, payload: { status: "denied", code } });
  expect(note.stored()).toBe(note.source);
});

test("honors the shared write lease", async () => {
  const note = await fixture("本文");
  await env.DB.prepare("UPDATE write_lease SET owner = 'other', expires_at = ?").bind(Date.now() + 60_000).run();
  expect(await note.edit({ replace_text: { old: "本文", new: "更新" } }))
    .toEqual({ failed: true, payload: { status: "busy", code: "busy" } });
  expect(note.update).not.toHaveBeenCalled();
  expect(note.stored()).toBe(note.source);
});

test.each(["version", "md5Checksum"] as const)("does not upload after Drive changes its %s", async field => {
  const note = await fixture("本文");
  // The fixture sets the next Drive connection. Simulate a change after the initial lookup.
  const connect = vi.mocked(connectDrive).getMockImplementation()!;
  vi.mocked(connectDrive).mockImplementation((...args) => {
    const access = connect(...args);
    return { ...access, file: async (id, verify) => {
      const file = await access.file(id, verify);
      return id === "file" ? { ...file, [field]: "changed" } : file;
    } };
  });
  expect(await note.edit({ replace_text: { old: "本文", new: "更新" } }))
    .toEqual({ failed: true, payload: { status: "conflict", code: "conflict" } });
  expect(note.update).not.toHaveBeenCalled();
  expect(note.stored()).toBe(note.source);
});

test("edits a note, keeps its metadata, and updates read, search and audit", async () => {
  const note = await fixture("本文にだけある語を消す。 新しい検索語。", { change_summary: "前の理由" });
  const before = frontmatter(note.source)!.data;
  const relative_path = `content/agents/${member}/notes/synthetic.md`;
  const edited = await note.edit({ replace_text: { old: "本文にだけある語を消す。 ", new: "" } });
  const hash = await sha256(encode(note.stored()));
  expect(edited).toEqual({
    failed: false, payload: { status: "ok", action: "edited", doc_id: docID, relative_path, sha256: hash },
  });
  const { updated_at, ...after } = frontmatter(note.stored())!.data;
  expect(Date.parse(String(updated_at))).toBeGreaterThan(Date.parse(String(before.updated_at)));
  expect({ ...after, updated_at: before.updated_at }).toEqual({ ...before, change_summary: reason });
  expect((await call("karte_read", { doc_id: docID })).payload.document)
    .toMatchObject({ sha256: hash, body: "新しい検索語。" });
  expect((await call("karte_search", { query: "新しい検索語" })).payload.results)
    .toEqual([expect.objectContaining({ doc_id: docID, sha256: hash })]);
  expect((await call("karte_search", { query: "本文にだけある語" })).payload.results).toEqual([]);
  const audit = await env.AUDIT.prepare("SELECT * FROM write_audit_events").all();
  expect(audit.results).toEqual([expect.objectContaining({ operation: "write", path: relative_path, sha256: hash, member_id: member })]);
  expect(JSON.stringify(audit.results)).not.toContain(reason);
  expect(JSON.stringify(audit.results)).not.toContain("新しい検索語");
});

test("edits a report and preserves legacy YAML tags", async () => {
  const doc_id = `report-${member}-2028-02-29`;
  const source = formatDocument({ ...header, doc_id, kind: "report" }, "前の本文")
    .replace(/^tags: .*$/m, 'tags: ["Report", "会議"]');
  const report = await mockDrive(source, "reports", "2028-02-29.md");
  expect(await call("karte_edit", {
    member_id: member, doc_id, base_sha256: report.hash, change_summary: reason,
    replace_text: { old: "前", new: "今" },
  })).toMatchObject({ failed: false, payload: { action: "edited", doc_id } });
  expect(frontmatter(report.stored())).toMatchObject({ body: "今の本文", data: { tags: ["Report", "会議"] } });
});

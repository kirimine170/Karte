import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { beforeEach, expect, test, vi } from "vitest";
import { folderMime, type DriveFile } from "../src/drive/access";
import { connectDrive } from "../src/drive/connect";
import { mcp } from "../src/mcp";
import { decode, sha256, type Env } from "../src/shared";
import { frontmatter } from "../src/sync/document";

vi.mock("../src/drive/connect", () => ({ connectDrive: vi.fn() }));

const env = bindings as Env & { DOC_MIGRATIONS: D1Migration[]; AUDIT_MIGRATIONS: D1Migration[] };
const actor = "agent:grok:synthetic";
const note = { member_id: "KT-9001", slug: "synthetic", content: "前の本文" };

beforeEach(async () => {
  await reset();
  vi.resetAllMocks();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS);
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS);
  const policy = { protocol_version: "1.0", actors: {
    [actor]: { sensitivity_ceiling: "internal", projects: ["agents"], capabilities: ["write"] },
  } };
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'").bind(JSON.stringify(policy)).run();
  await env.DB.prepare("INSERT INTO agent_tokens VALUES (?, ?, ?, NULL, ?)")
    .bind(actor, await sha256(new Uint8Array(32)), "2026-01-02T03:04:05Z", note.member_id).run();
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

async function write(args: object) {
  const result = await rpc<{ isError?: boolean; content: { text: string }[] }>("tools/call", {
    name: "karte_write_note", arguments: args,
  });
  return JSON.parse(result.content[0].text);
}

function mockDrive() {
  const folders: DriveFile[] = ["root", "agents", note.member_id, "notes"].map((name, i, names) => ({
    id: name, name, mimeType: folderMime, parents: i ? [names[i - 1]] : [],
  }));
  let file: DriveFile | undefined;
  let bytes: ArrayBuffer;
  function upload(source: ArrayBuffer) {
    bytes = source;
    const version = String(Number(file?.version ?? 0) + 1);
    file = {
      id: "note", name: note.slug + ".md", parents: ["notes"], mimeType: "text/markdown",
      size: String(bytes.byteLength), version, md5Checksum: "revision-" + version,
    };
    return file;
  }
  vi.mocked(connectDrive).mockReturnValue({
    file: async id => [file, ...folders].find(entry => entry?.id === id)!,
    namedChildren: async (parent, name) => ({
      files: [...folders, ...(file ? [file] : [])].filter(entry => entry.parents?.includes(parent) && entry.name === name),
    }),
    download: async () => bytes,
    createMarkdown: async (_parent, _name, source) => upload(source),
    updateMarkdown: async (_id, source) => upload(source),
    startToken: async () => { throw new Error("unexpected startToken"); },
    children: async () => { throw new Error("unexpected children"); },
    changes: async () => { throw new Error("unexpected changes"); },
    createFolder: async () => { throw new Error("unexpected createFolder"); },
  });
  return () => frontmatter(decode(bytes))!;
}

test("shows the writing rules in initialize and both write tools", async () => {
  const { instructions } = await rpc<{ instructions: string }>("initialize");
  const { tools } = await rpc<{ tools: { name: string; description: string; inputSchema: {
    required: string[]; properties: Record<string, unknown>;
  } }[] }>("tools/list");
  const writes = tools.filter(tool => tool.name.startsWith("karte_write_"));
  expect(writes.map(tool => tool.name)).toEqual(["karte_write_report", "karte_write_note"]);
  for (const text of [instructions, ...writes.map(tool => tool.description)]) {
    expect(text.split("\n")).toHaveLength(7);
    for (const rule of ["今の状態", "全文を書き直し", "決まったこと", "まだ決まっていないこと",
      "karte_edit", "karte_supersede", "見出し", "短く平易", "古い内容は消し", "日付つきの節", "理由や経緯", "change_summary"]) {
      expect(text).toContain(rule);
    }
  }
  for (const { inputSchema } of writes) {
    expect(inputSchema.required).not.toContain("change_summary");
    expect(inputSchema.properties.change_summary).toMatchObject({ type: "string", maxLength: 500 });
  }
});

test("requires a summary on update and stores only the latest one in frontmatter", async () => {
  const stored = mockDrive();
  const created = await write(note);
  expect(created).toMatchObject({ status: "ok", action: "created" });
  expect(stored().data).not.toHaveProperty("change_summary");

  const update = { ...note, content: "今の本文", base_sha256: created.sha256 };
  expect(await write({ ...update, member_id: "KT-9002" })).toMatchObject({ status: "denied", code: "member_mismatch" });
  expect(await write(update)).toMatchObject({
    status: "invalid", code: "change_summary_required", reason: expect.stringContaining("change_summary"),
  });
  const changed = await write({ ...update, change_summary: "前の理由" });
  expect(changed).toMatchObject({ status: "ok", action: "updated" });

  const reason = '構成を「決まったこと」にそろえた。\n確認しやすくするため。';
  const updated = await write({ ...update, base_sha256: changed.sha256, change_summary: "  " + reason + "\n" });
  expect(updated).toMatchObject({ status: "ok", action: "updated" });
  expect(updated).not.toHaveProperty("change_summary");
  expect(stored().data.change_summary).toBe(reason);
  expect(stored().body).toBe(update.content);
  expect(await env.DB.prepare("SELECT docs.body, search_bodies.body_lower AS search_body FROM docs JOIN search_bodies USING (drive_file_id)").first())
    .toEqual({ body: update.content, search_body: update.content });
  const audit = await env.AUDIT.prepare("SELECT * FROM write_audit_events").all();
  expect(JSON.stringify(audit.results)).not.toContain(update.content);
  expect(JSON.stringify(audit.results)).not.toContain("確認しやすくするため");
});

test.each(["", " 　\t\n", "\x00\x01\u0085", "文".repeat(501)])("rejects an invalid summary %j", async change_summary => {
  expect(await write({ ...note, change_summary })).toEqual({ status: "invalid", code: "invalid_arguments" });
  expect(connectDrive).not.toHaveBeenCalled();
});

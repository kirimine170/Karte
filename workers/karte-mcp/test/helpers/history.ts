import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { expect, vi } from "vitest";
import { folderMime, type DriveFile } from "../../src/drive/access";
import { connectDrive } from "../../src/drive/connect";
import { mcp } from "../../src/mcp";
import { decode, encode, sha256, type Env } from "../../src/shared";
import { documentWrites } from "../../src/sync/document";
import { formatDocument } from "../../src/sync/format";

export const env = bindings as Env & { DOC_MIGRATIONS: D1Migration[]; AUDIT_MIGRATIONS: D1Migration[] };
export const actor = "agent:grok:synthetic";
export const member = "KT-9001";
export const docID = `note-${member}:synthetic`;
export const targetID = `note-${member}:replacement`;
export const now = "2026-01-02T03:04:05Z";
export const reason = "今の状態を反映した。";

export async function policy(overrides = {}) {
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'")
    .bind(JSON.stringify({ protocol_version: "1.0", actors: { [actor]: {
      capabilities: ["read", "search", "write"], projects: ["agents"], sensitivity_ceiling: "internal", ...overrides,
    } } })).run();
}

export async function setup() {
  await reset();
  vi.resetAllMocks();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS);
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS);
  await policy();
  await env.DB.prepare("INSERT INTO agent_tokens VALUES (?, ?, ?, NULL, ?)")
    .bind(actor, await sha256(new Uint8Array(32)), now, member).run();
}

export async function rpc<T>(method: string, params?: object) {
  const response = await mcp(new Request("https://worker.test/mcp", {
    method: "POST",
    headers: { Authorization: "Bearer " + actor + "." + "A".repeat(43), "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }), { ...env, DRIVE_ROOT_FOLDER_ID: "root" });
  expect(response.status).toBe(200);
  return (await response.json<{ result: T }>()).result;
}

export async function call(name: string, args: object) {
  const result = await rpc<{ isError?: boolean; content: { text: string }[] }>("tools/call", { name, arguments: args });
  const text = result.content[0].text;
  return { failed: result.isError ?? false, payload: text.startsWith("{") ? JSON.parse(text) : text };
}

interface Stored {
  file: DriveFile;
  bytes: ArrayBuffer;
}

export function mockDrive() {
  const folders: DriveFile[] = [
    { id: "root", name: "root", mimeType: folderMime },
    { id: "agents", name: "agents", mimeType: folderMime, parents: ["root"] },
    { id: member, name: member, mimeType: folderMime, parents: ["agents"] },
    ...["notes", "reports"].map(dir => ({ id: dir, name: dir, mimeType: folderMime, parents: [member] })),
  ];
  const files = new Map<string, Stored>();
  function store(dir: string, name: string, bytes: ArrayBuffer) {
    const id = `${dir}/${name}`;
    const version = String(Number(files.get(id)?.file.version ?? 0) + 1);
    const file = { id, parents: [dir], name, version, mimeType: "text/markdown", size: String(bytes.byteLength),
      md5Checksum: "revision-" + version, modifiedTime: now };
    files.set(id, { file, bytes });
    return { ...file };
  }
  const unexpected = async () => { throw new Error("unexpected Drive request"); };
  const update = vi.fn(async (id: string, bytes: ArrayBuffer) => {
    const { file } = files.get(id)!;
    return store(file.parents![0], file.name, bytes);
  });
  vi.mocked(connectDrive).mockReturnValue({
    file: async id => ({ ...(files.get(id)?.file ?? folders.find(entry => entry.id === id))! }),
    namedChildren: async (parent, name) => ({
      files: [...folders, ...Array.from(files.values(), each => each.file)]
        .filter(entry => entry.parents?.includes(parent) && entry.name === name).map(entry => ({ ...entry })),
    }),
    download: async id => files.get(id)!.bytes,
    createMarkdown: async (parent, name, bytes) => store(parent, name, bytes),
    updateMarkdown: update,
    startToken: unexpected, children: unexpected, changes: unexpected, createFolder: unexpected,
  });

  async function seed(doc_id = docID, overrides = {}, body = "前の本文") {
    const report = doc_id.startsWith("report-");
    const dir = report ? "reports" : "notes";
    const name = (report ? doc_id.slice(-10) : doc_id.split(":").at(-1)) + ".md";
    const source = formatDocument({
      doc_id, title: name, author_id: member, project: "agents", kind: report ? "report" : "note",
      created_at: now, updated_at: now, sensitivity: "internal", tags: [report ? "report" : "note"], ...overrides,
    }, body);
    const bytes = encode(source).buffer;
    const path = `content/agents/${member}/${dir}/${name}`;
    const file = store(dir, name, bytes);
    const writes = await documentWrites(env.DB, file, path, bytes, 0);
    if (typeof writes === "string") throw new Error(writes);
    await env.DB.batch(writes);
    return { source, hash: await sha256(bytes), path, stored: () => decode(files.get(file.id)!.bytes) };
  }
  return { seed, update, stored: (id = "notes/synthetic.md") => decode(files.get(id)!.bytes) };
}

export function changeArgs(hash: string, doc_id = docID) {
  return { doc_id, member_id: member, base_sha256: hash, change_summary: reason };
}

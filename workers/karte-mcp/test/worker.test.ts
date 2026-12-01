import { applyD1Migrations, type D1Migration, reset, SELF } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { beforeEach, expect, test, vi } from "vitest";
import { Budget, DriveError, folderMime, type ChangesPage, type DriveAccess, type DriveFile } from "../src/drive/access";
import { assertion, ServiceAccountDrive } from "../src/drive/service-account";
import { mcp } from "../src/mcp";
import { encode, sha256, type Env } from "../src/shared";
import { maxFileBytes, sync } from "../src/sync/sync";
import policy from "./fixtures/workspace/.mdsys/context/v1/policy.json";
import queries from "./golden/queries.json";
import golden from "./golden/results.json";

const env = bindings as Env & { DOC_MIGRATIONS: D1Migration[]; AUDIT_MIGRATIONS: D1Migration[] };
const root = "root";
const agent = "agent:grok:synthetic";
const fixed = "2026-01-02T03:04:05Z";

beforeEach(async () => {
  await reset();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS);
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS);
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'").bind(JSON.stringify(policy)).run();
});

class FakeDrive implements DriveAccess {
  files = new Map<string, DriveFile>();
  bodies = new Map<string, Uint8Array<ArrayBuffer>>();
  page: ChangesPage = { newStartPageToken: "changes" };
  downloads: string[] = [];
  downloaded = 0;
  calls = 0;
  starts = 0;
  fail = false;
  seenTokens: string[] = [];
  pageSize = 30;

  folder(id: string, parent: string, name = id) {
    this.files.set(id, { id, name, mimeType: folderMime, parents: [parent] });
  }

  put(id: string, body: string, parent = root, name = id + ".md") {
    const data = encode(body);
    this.bodies.set(id, data);
    const md5Checksum = "revision-" + (Number(this.files.get(id)?.version ?? 0) + 1);
    this.files.set(id, { id, name, parents: [parent], mimeType: "text/plain", size: String(data.length),
      md5Checksum, modifiedTime: fixed, version: md5Checksum.split("-")[1] });
  }

  async startToken() {
    this.calls++;
    this.starts++;
    return "start";
  }

  async children(id: string, token?: string) {
    this.calls++;
    const offset = Number(token ?? 0);
    const files = [...this.files.values()].filter(file => file.parents?.includes(id) && !file.trashed);
    const next = offset + this.pageSize;
    return { files: files.slice(offset, next), nextPageToken: next < files.length ? String(next) : undefined };
  }

  async changes(token: string) {
    this.calls++;
    this.seenTokens.push(token);
    const page = this.page;
    this.page = { newStartPageToken: page.nextPageToken ?? page.newStartPageToken };
    return page;
  }

  async file(id: string) {
    this.calls++;
    if (id === root) return { id, name: "M1-test", mimeType: folderMime };
    const file = this.files.get(id);
    if (!file) throw new DriveError(404);
    return { ...file };
  }

  async download(id: string, offset: number, length: number) {
    this.calls++;
    if (this.fail) {
      this.fail = false;
      throw new DriveError(503);
    }
    this.downloads.push(id);
    this.downloaded += length;
    return this.bodies.get(id)!.slice(offset, offset + length).buffer;
  }

  async tick() {
    this.calls = 0;
    const before = this.downloaded;
    await sync(env.DB, this, root);
    expect(this.calls).toBeLessThanOrEqual(20);
    expect(this.downloaded - before).toBeLessThanOrEqual(512 * 1024);
  }
}

const state = () => env.DB.prepare("SELECT scanning, last_scan_at, generation, failures, last_error FROM sync_state")
  .first<{ scanning: number; last_scan_at: string; generation: number; failures: number; last_error: string }>();
const paths = async () => (await env.DB.prepare("SELECT path FROM docs ORDER BY path").all<{ path: string }>())
  .results.map(row => row.path);
const markdown = (id: string, body = "Synthetic body") => `---\ndoc_id: ${id}\n---\n\n${body}\n`;

async function issue(id = agent) {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...secret)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await env.DB.prepare("INSERT INTO agent_tokens VALUES (?, ?, ?, NULL)").bind(id, await sha256(secret), fixed).run();
  return id + "." + token;
}

const send = (body: object | string, token?: string, extra?: Record<string, string>) =>
  SELF.fetch("https://worker.test/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...extra },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const rpc = (method: string, params?: object) => ({ jsonrpc: "2.0", method, id: 1, params });

test("checks Origin and authenticates before protocol or content type", async () => {
  const token = await issue();
  expect((await send(rpc("ping"), token)).status).toBe(200);
  expect((await send(rpc("ping"), token, { Origin: "https://any.example" })).status).toBe(403);
  expect((await mcp(new Request("https://worker.test/mcp", {
    method: "POST", headers: { Origin: "" },
  }), env)).status).toBe(403);
  expect((await send(rpc("ping"), undefined, { "Content-Type": "text/plain" })).status).toBe(401);
  expect((await send(rpc("ping"), token + "x")).status).toBe(401);
  expect((await send(rpc("ping"), token.slice(0, -1) + "B")).status).toBe(401);
  const secret = token.split(".")[1];
  expect((await send(rpc("ping"), "agent:grok:Invalid." + secret)).status).toBe(401);
  await env.DB.prepare("UPDATE agent_tokens SET revoked_at = ?").bind(fixed).run();
  const revoked = await send(rpc("ping"), token);
  expect(revoked.status).toBe(401);
  expect(revoked.headers.get("WWW-Authenticate")).toBe("Bearer");
});

test("negotiates versions, lists authorized tools and accepts notifications", async () => {
  const token = await issue();
  const init = await (await send(rpc("initialize", { protocolVersion: "2025-03-26" }), token,
    { "MCP-Protocol-Version": "2025-03-26" })).json<{ result: { protocolVersion: string } }>();
  expect(init.result.protocolVersion).toBe("2025-03-26");
  const latest = await (await send(rpc("initialize"), token)).json<{ result: { protocolVersion: string } }>();
  expect(latest.result.protocolVersion).toBe("2025-06-18");
  const listing = await (await send(rpc("tools/list"), token)).json<{ result: { tools: unknown[] } }>();
  expect(listing.result.tools).toMatchObject([
    { name: "karte_search", inputSchema: { required: ["query"], additionalProperties: false } },
    { name: "karte_read", inputSchema: { required: ["doc_id"], additionalProperties: false } },
  ]);
  const notice = await send({ jsonrpc: "2.0", method: "notifications/initialized" }, token);
  expect(notice.status).toBe(202);
  expect(await notice.text()).toBe("");
  expect((await send({ ...rpc("ping"), id: null }, token)).status).toBe(200);
  expect((await send(rpc("ping"), token, { "Content-Type": "text/plain" })).status).toBe(415);
  expect((await send(rpc("ping"), token, { "Content-Type": "Application/JSON; charset=utf-8" })).status).toBe(200);
  expect((await send(rpc("ping"), token, { "MCP-Protocol-Version": "2024-11-05" })).status).toBe(400);
  expect((await send(" ".repeat(1024 * 1024 + 1), token)).status).toBe(400);
  expect((await SELF.fetch("https://worker.test/mcp")).status).toBe(405);
  expect((await SELF.fetch("https://worker.test/other")).status).toBe(404);

  await env.DB.prepare("UPDATE config SET value = ?").bind('{"protocol_version":"1.0","actors":{}}').run();
  expect((await send(rpc("ping"), token)).status).toBe(401);
});

test("scans in pages, resumes downloads, and applies Drive changes", async () => {
  const drive = new FakeDrive();
  drive.pageSize = 2;
  drive.folder("notes", root);
  drive.folder("more", root);
  drive.folder(".trash", root);
  drive.put("ignore", "ignore", root, "ignore.txt");
  drive.put("trashed-subtree", markdown("trashed-subtree"), ".trash");
  drive.put("large", markdown("large", "x".repeat(1_850_000)), "notes");
  drive.put("over", markdown("over", "x".repeat(maxFileBytes)), "notes");
  for (const id of ["change", "gone", "trash", "move"]) drive.put(id, markdown(id), "more");
  drive.fail = true;
  await drive.tick();
  expect((await state())?.scanning).toBe(1);
  let sawFailure = false;
  for (let i = 0; i < 15 && (await state())?.scanning; i++) {
    await drive.tick();
    if ((await state())?.failures === 1) {
      sawFailure = true;
      expect((await state())?.last_error).toBe("Drive API returned HTTP 503");
    }
  }
  expect(sawFailure).toBe(true);
  expect((await state())?.scanning).toBe(0);
  expect((await state())?.failures).toBe(0);
  expect(drive.downloads.filter(id => id === "large")).toHaveLength(4);
  expect(await paths()).toEqual([
    "content/more/change.md", "content/more/gone.md", "content/more/move.md", "content/more/trash.md", "content/notes/large.md",
  ]);
  expect(await env.DB.prepare("SELECT code FROM sync_diagnostics WHERE file_id = 'over'").first("code")).toBe("document_too_large");

  drive.put("change", markdown("change", "Edited"), "more");
  drive.files.delete("gone");
  drive.files.get("trash")!.trashed = true;
  drive.files.get("move")!.parents = ["outside"];
  drive.put("new", markdown("new"));
  drive.page = { nextPageToken: "next", changes: ["change", "gone", "trash", "move", "new"].map(fileId => ({
    fileId, file: drive.files.get(fileId), removed: fileId === "gone",
  })) };
  await drive.tick();
  expect(await paths()).toEqual(["content/more/change.md", "content/new.md", "content/notes/large.md"]);
  expect(await env.DB.prepare("SELECT body FROM docs WHERE doc_id = 'change'").first("body")).toBe("Edited\n");
  expect(drive.seenTokens).toEqual(["start"]);

  const count = drive.downloads.length;
  drive.page = { newStartPageToken: "steady", changes: [{ fileId: "change", file: drive.files.get("change") }] };
  await drive.tick();
  expect(drive.seenTokens).toEqual(["start", "next"]);
  expect(drive.downloads.length).toBe(count);

  drive.files.get("notes")!.name = "renamed";
  drive.page = { newStartPageToken: "steady", changes: [{ fileId: "notes", file: drive.files.get("notes") }] };
  await drive.tick();
  expect(await paths()).not.toContain("content/notes/large.md");
  await drive.tick();
  for (let i = 0; i < 15 && (await state())?.scanning; i++) await drive.tick();
  expect(await paths()).toContain("content/renamed/large.md");

  drive.files.delete("new");
  await env.DB.prepare("UPDATE sync_state SET last_scan_at = '2000-01-01T00:00:00Z'").run();
  await drive.tick();
  for (let i = 0; i < 15 && (await state())?.scanning; i++) await drive.tick();
  expect(drive.starts).toBe(3);
  expect(await paths()).not.toContain("content/new.md");
});

test("clears the index when both changes and the root return 403, then rebuilds it", async () => {
  const drive = new FakeDrive();
  drive.put("alpha", "---\ndoc_id: alpha\nproject: agents\n---\n\nSynthetic body");
  drive.put("invalid", "Missing frontmatter");
  await drive.tick();

  const token = await issue();
  const call = async (name: string, args: object) => {
    const response = await send(rpc("tools/call", { name, arguments: args }), token);
    const { result } = await response.json<{ result: { content: { text: string }[] } }>();
    return JSON.parse(result.content[0].text);
  };
  const search = () => call("karte_search", { query: "Synthetic" });
  const read = () => call("karte_read", { doc_id: "alpha" });
  expect((await search()).results).toHaveLength(1);
  expect((await read()).status).toBe("ok");
  expect(await env.DB.prepare("SELECT code FROM sync_diagnostics").first("code")).toBe("invalid_frontmatter");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO scan_queue (folder_id, path) VALUES ('root', 'content')"),
    env.DB.prepare("INSERT INTO pending_files (id, path) VALUES ('partial', 'content/partial.md')"),
    env.DB.prepare("INSERT INTO file_chunks VALUES ('partial', 0, X'6162')"),
  ]);

  vi.spyOn(drive, "changes").mockRejectedValueOnce(new DriveError(403));
  const rootFile = vi.spyOn(drive, "file").mockRejectedValueOnce(new DriveError(403));
  await drive.tick();
  expect(rootFile).toHaveBeenCalledWith(root);
  expect((await search()).results).toEqual([]);
  expect((await read()).status).toBe("denied");
  for (const table of ["docs", "search_bodies", "folders", "scan_queue", "pending_files", "file_chunks", "sync_diagnostics"]) {
    expect(await env.DB.prepare(`SELECT 1 FROM ${table} LIMIT 1`).first(), table).toBeNull();
  }
  expect((await state())?.last_error).toBe("Drive API returned HTTP 403");

  await drive.tick();
  expect(drive.starts).toBe(2);
  expect((await search()).results).toHaveLength(1);
  expect((await read()).status).toBe("ok");
});

test("clears the index when the weekly start token and the root return 404", async () => {
  const drive = new FakeDrive();
  drive.put("alpha", markdown("alpha"));
  await drive.tick();
  expect(await paths()).toEqual(["content/alpha.md"]);
  await env.DB.prepare("UPDATE sync_state SET last_scan_at = '2000-01-01T00:00:00Z'").run();

  const start = vi.spyOn(drive, "startToken").mockRejectedValueOnce(new DriveError(404));
  const rootFile = vi.spyOn(drive, "file").mockRejectedValueOnce(new DriveError(404));
  await drive.tick();
  expect(start).toHaveBeenCalledOnce();
  expect(rootFile).toHaveBeenCalledExactlyOnceWith(root);
  expect(await paths()).toEqual([]);
  expect((await state())?.last_error).toBe("Drive API returned HTTP 404");
});

test.each([
  { status: 403, checksRoot: true },
  { status: 503, checksRoot: false },
])("keeps the index when changes returns $status and the root is available", async ({ status, checksRoot }) => {
  const drive = new FakeDrive();
  drive.put("alpha", markdown("alpha"));
  await drive.tick();

  vi.spyOn(drive, "changes").mockRejectedValueOnce(new DriveError(status));
  const rootFile = vi.spyOn(drive, "file");
  await drive.tick();
  expect(rootFile).toHaveBeenCalledTimes(checksRoot ? 1 : 0);
  if (checksRoot) expect(rootFile).toHaveBeenCalledWith(root);
  expect(await paths()).toEqual(["content/alpha.md"]);
  expect((await state())?.last_error).toBe(`Drive API returned HTTP ${status}`);
});

test("signs a Drive JWT using an RSA key generated in the test", async () => {
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) };
  const { privateKey, publicKey } = await crypto.subtle.generateKey(algorithm, true, ["sign", "verify"]) as CryptoKeyPair;
  const raw = await crypto.subtle.exportKey("pkcs8", privateKey);
  const pem = "-----BEGIN PRIVATE KEY-----\n" + btoa(String.fromCharCode(...new Uint8Array(raw))) + "\n-----END PRIVATE KEY-----";
  const issued = 1760000000;
  const jwt = await assertion({ client_email: "synthetic@example.invalid", private_key: pem }, issued);
  expect(jwt).toMatch(/^[\w-]+\.[\w-]+\.[\w-]+$/);
  const [header, claims, signature] = jwt.split(".");
  const unpack = (part: string) => atob(part.replace(/-/g, "+").replace(/_/g, "/"));
  expect(JSON.parse(unpack(header))).toEqual({ alg: "RS256", typ: "JWT" });
  expect(JSON.parse(unpack(claims))).toEqual({
    iss: "synthetic@example.invalid", scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token", iat: issued, exp: issued + 3600,
  });
  const bytes = Uint8Array.from(unpack(signature), value => value.charCodeAt(0));
  expect(await crypto.subtle.verify(algorithm, publicKey, bytes, encode(header + "." + claims))).toBe(true);
});

test("uses a cached token and validates shared Drive requests and media ranges", async () => {
  await env.DB.prepare("INSERT INTO google_token VALUES (1, ?, ?)").bind("synthetic-access", Date.now() / 1000 + 3600).run();
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    const parsed = new URL(request.url);
    expect(parsed.origin).toBe("https://www.googleapis.com");
    const headers = request.headers;
    expect(headers.get("Authorization")).toBe("Bearer synthetic-access");
    expect(request.redirect).toBe("manual");
    expect(parsed.searchParams.get("supportsAllDrives")).toBe("true");
    if (parsed.searchParams.get("alt") === "media") {
      expect(headers.get("Range")).toBe("bytes=4-6");
      return new Response("abc", { status: 206, headers: { "Content-Range": "bytes 4-6/8" } });
    }
    expect(parsed.searchParams.get("driveId")).toBe("synthetic-drive");
    expect(parsed.searchParams.get("includeItemsFromAllDrives")).toBe("true");
    expect(parsed.searchParams.get("corpora")).toBe("drive");
    expect(parsed.searchParams.get("q")).toBe("'folder' in parents and trashed = false");
    expect(parsed.searchParams.get("pageToken")).toBe("page");
    return Response.json({ files: [] });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    const budget = new Budget();
    const drive = new ServiceAccountDrive({ ...env, DRIVE_ID: "synthetic-drive" }, budget);
    expect(await drive.children("folder", "page")).toEqual({ files: [] });
    expect(new TextDecoder().decode(await drive.download("file", 4, 3, 8))).toBe("abc");
    fetcher.mockResolvedValueOnce(new Response("abcdef", { status: 200 }));
    await expect(drive.download("file", 4, 3, 8)).rejects.toThrow("range mismatch");
    fetcher.mockResolvedValueOnce(new Response(null, {
      status: 302, headers: { Location: "https://redirect-target.invalid" },
    }));
    await expect(drive.startToken()).rejects.toThrow("Drive API returned HTTP 302");
    expect(budget.requests).toBe(16);
    budget.requests = 0;
    await expect(drive.startToken()).rejects.toThrow("request budget exhausted");
    expect(fetcher).toHaveBeenCalledTimes(4);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("returns field errors and audits rejected tool calls", async () => {
  const token = await issue();
  const cases = [
    ["karte_read", { id: "alpha" }, "doc_id: required"],
    ["karte_read", {}, "doc_id: required"],
    ["karte_read", { doc_id: 1 }, "doc_id: must be a string"],
    ["karte_read", { doc_id: " " }, "doc_id: must not be blank"],
    ["karte_read", { doc_id: "青".repeat(257) }, "doc_id: must have at most 256 characters"],
    ["karte_read", { doc_id: "alpha", id: "extra" }, "id: unknown field"],
    ["karte_read", [], "arguments: must be an object"],
    ["karte_read", null, "arguments: must be an object"],
    ["karte_read", "alpha", "arguments: must be an object"],
    ["karte_read", undefined, "arguments: required"],
    ["karte_search", {}, "query: required"],
    ["karte_search", { query: "API", top_k: 21 }, "top_k: must be <= 20"],
    ["karte_search", { query: "API", top_k: 1.5 }, "top_k: must be an integer"],
    ["karte_search", { query: "API", tags: [1] }, "tags[0]: must be a string"],
    ["karte_search", { query: "API", tags: [] }, "tags: must have at least 1 items"],
    ["karte_search", { query: "API", projects: ["bad/project"] }, "projects[0]: invalid format"],
    ["karte_search", { query: "API", sensitivity: "unsupported" }, "sensitivity: unsupported value"],
  ] as const;
  for (const [name, args, issue] of cases) {
    const response = await send(rpc("tools/call", { name, arguments: args }), token);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      jsonrpc: "2.0", id: 1,
      result: { content: [{ type: "text", text: `invalid arguments: ${issue}` }], isError: true },
    });
  }
  const unknown = await send(rpc("tools/call", { name: "unknown", arguments: [] }), token);
  expect(await unknown.json()).toEqual({
    jsonrpc: "2.0", id: 1, error: { code: -32602, message: "unknown tool: unknown" },
  });
  expect(await env.AUDIT.prepare(
    "SELECT count(*) AS count FROM audit_events WHERE status = 'invalid' AND result_count = 0 AND error_code = 'invalid_arguments'",
  ).first("count")).toBe(cases.length);
});

test("redacts internal D1 failures during a valid tool call", async () => {
  const token = await issue();
  await env.DB.prepare("DROP TABLE docs").run();
  const response = await send(rpc("tools/call", { name: "karte_read", arguments: { doc_id: "alpha" } }), token);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    jsonrpc: "2.0", id: 1,
    result: { content: [{ type: "text", text: "processing failed" }], isError: true },
  });
});

test("matches the Go shared context handler on the same synthetic documents", async () => {
  const fixtures = import.meta.glob([
    "./fixtures/workspace/content/**/*.{md,MD}",
    "../../../scripts/unix/testdata/synthetic-workspace/content/**/*.md",
  ], { eager: true, query: "?raw", import: "default" }) as Record<string, string>;
  const drive = new FakeDrive();
  for (const [fixture, body] of Object.entries(fixtures)) {
    const relative = fixture.split("/content/")[1];
    const parts = relative.split("/");
    const name = parts.pop()!;
    let parent = root;
    for (const part of parts) {
      const id = parent + "/" + part;
      drive.folder(id, parent, part);
      parent = id;
    }
    drive.put(relative, body, parent, name);
  }
  await drive.tick();
  for (let i = 0; i < 20 && (await state())?.scanning; i++) await drive.tick();
  expect(await paths()).toHaveLength(6);

  const tokens = new Map<string, string>();
  const actual = [];
  for (const { agent, name, arguments: args } of queries) {
    if (!tokens.has(agent)) tokens.set(agent, await issue(agent));
    const response = await send(rpc("tools/call", { name, arguments: args }), tokens.get(agent));
    expect(response.status).toBe(200);
    const { result } = await response.json<{ result: { content: { type: string; text: string }[]; isError?: boolean } }>();
    expect(result.content).toEqual([{ type: "text", text: expect.any(String) }]);
    const text = result.content[0].text;
    actual.push({ isError: !!result.isError, payload: result.isError ? text : JSON.parse(text) });
  }
  // Go redacts these two input errors. Check the Worker messages before comparing the shared fixture.
  const inputErrors = [
    [queries.length - 2, "invalid arguments: query: unknown field"],
    [queries.length - 1, "invalid arguments: top_k: must be >= 1"],
  ] as const;
  for (const [index, message] of inputErrors) {
    expect(actual[index]).toEqual({ isError: true, payload: message });
    actual[index] = { isError: true, payload: "processing failed" };
  }
  expect(actual).toEqual(golden);
  expect(await env.AUDIT.prepare("SELECT count(*) AS count FROM audit_events").first("count")).toBe(queries.length);
  expect(await env.AUDIT.prepare("SELECT count(*) AS count FROM audit_events WHERE actor_id IS NULL").first("count")).toBe(2);
  expect(await env.AUDIT.prepare("SELECT count(*) AS count FROM audit_events WHERE error_code = 'invalid_arguments'").first("count")).toBe(2);
});

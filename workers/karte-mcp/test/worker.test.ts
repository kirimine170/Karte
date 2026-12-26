import { applyD1Migrations, type D1Migration, reset, SELF } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import MarkdownIt from "markdown-it";
import { beforeEach, expect, test, vi } from "vitest";
import { Budget, DriveError, folderMime, type ChangesPage, type DriveAccess, type DriveFile } from "../src/drive/access";
import { connectDrive } from "../src/drive/connect";
import { assertion, ServiceAccountDrive } from "../src/drive/service-account";
import { UserOAuthDrive } from "../src/drive/user-oauth";
import worker from "../src/index";
import { mcp } from "../src/mcp";
import { postPreviewPath, postPreviewToolName } from "../src/post-preview";
import { decode, encode, sha256, type Env } from "../src/shared";
import { frontmatter } from "../src/sync/document";
import { maxFileBytes, sync } from "../src/sync/sync";
import { renderNote, useCsv } from "../src/web/csv";
import grokPolicy from "../examples/policy.grok-bots.json";
import policy from "./fixtures/workspace/.mdsys/context/v1/policy.json";
import queries from "./golden/queries.json";
import golden from "./golden/results.json";
import goReport from "./golden/report.json";

const env = bindings as Env & {
  DOC_MIGRATIONS: D1Migration[];
  AUDIT_MIGRATIONS: D1Migration[];
  BETA_TEST_DB: D1Database;
  BETA_TEST_AUDIT: D1Database;
};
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

  async namedChildren(id: string, name: string) {
    return { files: [...this.files.values()].filter(file =>
      file.parents?.includes(id) && file.name === name && !file.trashed) };
  }

  async createFolder(parent: string, name: string) {
    const id = crypto.randomUUID();
    this.folder(id, parent, name);
    return this.files.get(id)!;
  }

  async createMarkdown(parent: string, name: string, source: ArrayBuffer) {
    const id = crypto.randomUUID();
    this.put(id, decode(source), parent, name);
    return this.files.get(id)!;
  }

  async updateMarkdown(id: string, source: ArrayBuffer) {
    const file = this.files.get(id)!;
    this.put(id, decode(source), file.parents![0], file.name);
    return this.files.get(id)!;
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

test.each([
  ["alpha.beta.example", "karte.example.org"],
  ["karte.example.org", "alpha.beta.example"],
])("a beta Worker serves MCP only on its HTTPS origin %s", async (host, otherHost) => {
  const betaEnv = { ...env, BETA_HOST: host, WEB_HOST: host };
  for (const origin of [`https://${otherHost}`, "https://bravo.beta.example", "https://beta-preview.workers.dev", `http://${host}`]) {
    const request = new Request(`${origin}/mcp`, { method: "POST" });
    expect((await worker.fetch(request, betaEnv)).status).toBe(404);
    expect((await worker.fetch(new Request(`${origin}/healthz`), betaEnv)).status).toBe(404);
  }
  const request = new Request(`https://${host}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + await issue() },
    body: JSON.stringify(rpc("initialize")),
  });
  const response = await worker.fetch(request, betaEnv);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ result: { protocolVersion: expect.any(String) } });
});

async function seedOldDoc(id: string, path: string, body = "", db = env.DB) {
  await db.batch([
    db.prepare(`INSERT INTO docs
      (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256,
       md5, size, body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
      VALUES (?1, ?2, ?1, ?1, 'legacy', 'note', 'internal', '[]', ?3, '', 'revision-1',
      ?4, ?5, ?1, '', '[]', 'legacy', 'note', ?3, 1)`).bind(id, path, fixed, body.length, body),
    db.prepare("INSERT INTO search_bodies VALUES (?, ?)").bind(id, body.toLowerCase()),
  ]);
}

async function issue(id = agent, member: string | null = null, db = env.DB) {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  const token = btoa(String.fromCharCode(...secret)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  await db.prepare("INSERT INTO agent_tokens VALUES (?, ?, ?, NULL, ?)").bind(id, await sha256(secret), fixed, member).run();
  return id + "." + token;
}

const send = (body: object | string, token?: string, extra?: Record<string, string>) =>
  SELF.fetch("https://worker.test/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...extra },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
const rpc = (method: string, params?: object) => ({ jsonrpc: "2.0", method, id: 1, params });

test("beta teams with the same member and document IDs keep reads and audits separate", async () => {
  const alpha = { ...env, BETA_HOST: "alpha.beta.example" };
  const bravo = { ...env, BETA_HOST: "bravo.beta.example", DB: env.BETA_TEST_DB, AUDIT: env.BETA_TEST_AUDIT };
  await applyD1Migrations(bravo.DB, env.DOC_MIGRATIONS);
  await applyD1Migrations(bravo.AUDIT, env.AUDIT_MIGRATIONS);
  const betaPolicy = JSON.stringify({ protocol_version: "1.0", actors: {
    [agent]: { projects: ["legacy"], sensitivity_ceiling: "internal", capabilities: ["search", "read"] },
  } });
  for (const team of [alpha, bravo]) {
    await team.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'").bind(betaPolicy).run();
  }
  await seedOldDoc("same-doc", "content/same-doc.md", "alpha-only fixture", alpha.DB);
  await seedOldDoc("same-doc", "content/same-doc.md", "bravo-only fixture", bravo.DB);
  const alphaToken = await issue(agent, "KT-0004", alpha.DB);
  const bravoToken = await issue(agent, "KT-0004", bravo.DB);
  const read = (team: typeof alpha, token: string) => worker.fetch(new Request(`https://${team.BETA_HOST}/mcp`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(rpc("tools/call", { name: "karte_read", arguments: { doc_id: "same-doc" } })),
  }), team);

  for (const [team, token, otherToken, marker, otherMarker] of [
    [alpha, alphaToken, bravoToken, "alpha-only", "bravo-only"],
    [bravo, bravoToken, alphaToken, "bravo-only", "alpha-only"],
  ] as const) {
    const response = await read(team, token);
    expect(response.status).toBe(200);
    const content = await response.text();
    expect(content).toContain(marker);
    expect(content).not.toContain(otherMarker);
    expect((await read(team, otherToken)).status).toBe(401);
    const audit = await team.AUDIT.prepare("SELECT operation, status, actor_id_sha256, recorded_at FROM audit_events").all();
    expect(audit.results).toEqual([
      { operation: "read", status: "ok", actor_id_sha256: await sha256(agent), recorded_at: expect.any(String) },
    ]);
  }
});

test("beta health reports the last sync result without exposing Drive details", async () => {
  const beta = { ...env, BETA_HOST: "alpha.beta.example", DRIVE_ROOT_FOLDER_ID: root };
  const health = () => worker.fetch(new Request("https://alpha.beta.example/healthz"), beta);
  const initial = await health();
  expect(initial.status).toBe(503);
  expect(initial.headers.get("Cache-Control")).toBe("no-store");
  expect(await initial.json()).toEqual({ lastSyncAt: null, ok: null, reason: null });

  await env.DB.prepare("INSERT INTO drive_token VALUES (1, 'synthetic-access', ?)").bind(Date.now() / 1000 + 3600).run();
  const fetcher = vi.fn(async (url: string) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith("/startPageToken")) return Response.json({ startPageToken: "synthetic-page" });
    if (pathname.endsWith("/files/root")) return Response.json({ id: root, mimeType: folderMime });
    return Response.json({ files: [] });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    await worker.scheduled({} as ScheduledController, beta);
    const success = await health();
    expect(success.status).toBe(200);
    expect(await success.json()).toEqual({ lastSyncAt: expect.any(String), ok: true, reason: null });

    const { lastSyncAt } = await (await health()).json<{ lastSyncAt: string }>();
    fetcher.mockResolvedValue(Response.json({ error: "synthetic-private-detail" }, { status: 503 }));
    await worker.scheduled({} as ScheduledController, beta);
    const failure = await health();
    expect(failure.status).toBe(503);
    expect(await failure.json()).toEqual({ lastSyncAt: expect.any(String), ok: false, reason: "drive" });
    expect(await env.DB.prepare("SELECT json_extract(value, '$.lastSuccessAt') AS at FROM config WHERE key = 'sync_health'")
      .first("at")).toBe(lastSyncAt);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("search and read report stale sync and clear the notice after recovery", async () => {
  const token = await issue();
  const drive = new FakeDrive();
  drive.put("alpha", markdown("alpha"));
  await drive.tick();
  const check = async (diagnostics: unknown[]) => {
    for (const [name, args] of [
      ["karte_search", { query: "synthetic" }],
      ["karte_read", { doc_id: "alpha" }],
    ] as const) {
      const response = await worker.fetch(new Request("https://worker.test/mcp", {
        method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
        body: JSON.stringify(rpc("tools/call", { name, arguments: args })),
      }), env);
      const body = await response.json<{ result: { content: { text: string }[] } }>();
      expect(JSON.parse(body.result.content[0].text).diagnostics).toEqual(diagnostics);
    }
  };

  const successAt = await env.DB.prepare("SELECT json_extract(value, '$.lastSuccessAt') AS at FROM config WHERE key = 'sync_health'")
    .first<string>("at");
  const threshold = Date.parse(successAt!) + 30 * 60 * 1000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(threshold - 1);
  try {
    await check([]);
    clock.mockReturnValue(threshold);
    await check([{ code: "sync_stale", message: "Drive との同期が止まっています．表示が古いかもしれません．" }]);
  } finally {
    clock.mockRestore();
  }

  const beta = { ...env, BETA_HOST: "alpha.beta.example", DRIVE_ROOT_FOLDER_ID: root, DRIVE_AUTH: "user_oauth" };
  await worker.scheduled({} as ScheduledController, { ...beta, GOOGLE_DRIVE_REFRESH_TOKEN: "" });
  const health = await worker.fetch(new Request("https://alpha.beta.example/healthz"), beta);
  expect(health.status).toBe(503);
  expect(await health.json()).toEqual({ lastSyncAt: expect.any(String), ok: false, reason: "relogin" });
  await check([{ code: "sync_relogin", message: "Google の許可が切れました．運用者に連絡してください．" }]);
  await drive.tick();
  await check([]);
});

test("renders a Muse post preview from MCP image data or an uploaded photo", async () => {
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNoCNsMAALjAYp+pJ8lAAAAAElFTkSuQmCC";
  const dataUrl = `data:image/png;base64,${png}`;
  const quickAction = vi.fn(async (_action: string, options: unknown) => {
    const { screenshotOptions } = options as BrowserRunScreenshotOptions;
    return screenshotOptions?.encoding === "base64" ? new Response(dataUrl) :
      new Response(Uint8Array.from(atob(png), byte => byte.charCodeAt(0)), { headers: { "Content-Type": "image/png" } });
  });
  const previewEnv = { ...env, POST_PREVIEW_BROWSER: { quickAction } };
  const muse = await issue("agent:muse:nomatch");
  const searchOnly = await issue("agent:muse:search_only");
  const grok = await issue();
  const request = (path: string, body: BodyInit, token?: string) => mcp(new Request(`https://worker.test${path}`, {
    method: "POST", body, headers: {
      ...(typeof body === "string" ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  }), previewEnv);
  const callPreview = (args: object, token = muse) => request("/mcp", JSON.stringify(rpc("tools/call", {
    name: postPreviewToolName, arguments: args,
  })), token);

  for (const [token, visible] of [[muse, true], [grok, false], [searchOnly, false]] as const) {
    const list = await request("/mcp", JSON.stringify(rpc("tools/list")), token);
    const { result } = await list.json<{ result: { tools: { name: string }[] } }>();
    expect(result.tools.some(tool => tool.name === postPreviewToolName)).toBe(visible);
  }

  const caption = "夜の散歩 <img src=https://external.example/pixel>";
  const tags = ["散歩", "#写真", "#散歩"];
  const args = { image_data: dataUrl, caption, tags };
  expect(await (await callPreview(args, grok)).json()).toMatchObject({ error: { code: -32602 } });
  for (const invalid of [{ ...args, image_data: "https://external.example/photo.png" }, { ...args, tags: ["too many words"] }]) {
    expect(await (await callPreview(invalid)).json()).toMatchObject({ result: { isError: true } });
  }
  expect(quickAction).not.toHaveBeenCalled();

  const response = await callPreview(args);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.json()).toMatchObject({ result: { content: [{ type: "image", mimeType: "image/png", data: png }, { type: "text" }] } });
  const [action, options] = quickAction.mock.calls[0] as [string, { html: string; selector: string; cacheTTL: number }];
  expect(action).toBe("screenshot");
  expect(options).toMatchObject({ selector: "#post-preview[data-image-ready]", cacheTTL: 0 });
  expect(options.html).toContain("夜の散歩 &lt;img src=https://external.example/pixel&gt;");
  expect(options.html).toContain('<p class="tags">#散歩 #写真</p>');

  const upload = new FormData();
  upload.set("image", new File([Uint8Array.from(atob(png), byte => byte.charCodeAt(0))], "synthetic.png", { type: "image/png" }));
  upload.set("caption", caption);
  upload.set("tags", JSON.stringify(tags));
  expect((await request(postPreviewPath, upload)).status).toBe(401);
  expect((await request(postPreviewPath, upload, grok)).status).toBe(403);
  const download = await request(postPreviewPath, upload, muse);
  expect(download.status).toBe(200);
  expect(download.headers.get("Content-Type")).toBe("image/png");
  expect(download.headers.get("Cache-Control")).toBe("no-store");
  expect(new Uint8Array(await download.arrayBuffer())).toEqual(Uint8Array.from(atob(png), byte => byte.charCodeAt(0)));
  expect(quickAction).toHaveBeenCalledTimes(2);
});

test("checks Origin and authenticates before protocol or content type", async () => {
  const token = await issue();
  expect((await send(rpc("ping"), token)).status).toBe(200);
  expect((await send(rpc("ping"), token, { Origin: "https://any.example" })).status).toBe(403);
  for (const origin of ["https://muse.ai", "https://agent.meta.ai", "https://chatgpt.com"]) {
    const headers = { Origin: origin };
    const preflight = await SELF.fetch("https://worker.test/mcp", { method: "OPTIONS", headers });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    const rejected = await send(rpc("ping"), undefined, headers);
    expect(rejected.status).toBe(401);
    expect(rejected.headers.get("Access-Control-Allow-Origin")).toBe(origin);
    expect((await send(rpc("ping"), token, headers)).status).toBe(200);
  }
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
  expect(latest.result.protocolVersion).toBe("2025-11-25");
  for (const version of ["2025-06-18", "2025-11-25", "2099-01-01"]) {
    const negotiated = await send(rpc("initialize", { protocolVersion: version }), token,
      { "MCP-Protocol-Version": version });
    expect(await negotiated.json()).toMatchObject({
      result: { protocolVersion: version === "2099-01-01" ? "2025-11-25" : version },
    });
  }
  expect((await send(rpc("ping"), token, { "MCP-Protocol-Version": "2025-11-25" })).status).toBe(200);
  const listing = await (await send(rpc("tools/list"), token)).json<{ result: { tools: unknown[] } }>();
  expect(listing.result.tools).toMatchObject([
    { name: "karte_search", inputSchema: { required: ["query"], additionalProperties: false } },
    { name: "karte_read", inputSchema: { required: ["doc_id"], additionalProperties: false } },
    { name: "karte_history", inputSchema: { required: ["doc_id"], additionalProperties: false } },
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
    iss: "synthetic@example.invalid", scope: "https://www.googleapis.com/auth/drive",
    aud: "https://oauth2.googleapis.com/token", iat: issued, exp: issued + 3600,
  });
  const bytes = Uint8Array.from(unpack(signature), value => value.charCodeAt(0));
  expect(await crypto.subtle.verify(algorithm, publicKey, bytes, encode(header + "." + claims))).toBe(true);
});

test("uses a cached token and validates shared Drive requests and media ranges", async () => {
  await env.DB.prepare("INSERT INTO drive_token VALUES (1, ?, ?)").bind("synthetic-access", Date.now() / 1000 + 3600).run();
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
    fetcher.mockImplementationOnce(async (url, init) => {
      expect(new URL(url).searchParams.get("alt")).toBe("media");
      expect(new Headers(init.headers).has("Range")).toBe(false);
      return new Response("abc");
    });
    expect(new TextDecoder().decode(await drive.download("file", 0, 3, 3))).toBe("abc");
    fetcher.mockResolvedValueOnce(new Response("abcdef", { status: 200 }));
    await expect(drive.download("file", 4, 3, 8)).rejects.toThrow("range mismatch");
    fetcher.mockResolvedValueOnce(new Response(null, {
      status: 302, headers: { Location: "https://redirect-target.invalid" },
    }));
    await expect(drive.startToken()).rejects.toThrow("Drive API returned HTTP 302");
    expect(budget.requests).toBe(15);
    budget.requests = 0;
    await expect(drive.startToken()).rejects.toThrow("request budget exhausted");
    expect(fetcher).toHaveBeenCalledTimes(5);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("connectDrive keeps the service account unless user_oauth is set", () => {
  expect(connectDrive(env, new Budget())).toBeInstanceOf(ServiceAccountDrive);
  expect(connectDrive({ ...env, DRIVE_AUTH: "service_account" }, new Budget())).toBeInstanceOf(ServiceAccountDrive);
  expect(connectDrive({
    ...env, DRIVE_AUTH: "user_oauth",
    GOOGLE_OAUTH_CLIENT_ID: "client", GOOGLE_OAUTH_CLIENT_SECRET: "secret",
    GOOGLE_DRIVE_REFRESH_TOKEN: "user-refresh",
  }, new Budget())).toBeInstanceOf(UserOAuthDrive);
  expect(() => connectDrive({ ...env, DRIVE_AUTH: "other" }, new Budget()))
    .toThrow(/DRIVE_AUTH must be service_account or user_oauth/);
  expect(() => connectDrive({ ...env, DRIVE_KIND: "my-drive", DRIVE_AUTH: "service_account" }, new Budget()))
    .toThrow(/My Drive requires DRIVE_AUTH=user_oauth/);
});

test("uses the user corpus and changes feed for My Drive", async () => {
  const requests: URL[] = [];
  vi.stubGlobal("fetch", async (url: string | URL, init: RequestInit) => {
    const request = new Request(url, init);
    const parsed = new URL(request.url);
    if (parsed.origin === "https://oauth2.googleapis.com") {
      return Response.json({ access_token: "synthetic-access", expires_in: 3600 });
    }
    expect(request.headers.get("Authorization")).toBe("Bearer synthetic-access");
    expect(parsed.searchParams.has("driveId")).toBe(false);
    requests.push(parsed);
    return Response.json({ startPageToken: "changes-start", files: [], changes: [] });
  });
  try {
    const drive = connectDrive({
      ...env, BETA_HOST: "alpha.beta.example", DRIVE_ID: "", DRIVE_KIND: "my-drive", DRIVE_AUTH: "user_oauth",
      GOOGLE_DRIVE_OAUTH_CLIENT_ID: "drive-client", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-secret",
      GOOGLE_DRIVE_REFRESH_TOKEN: "refresh",
    }, new Budget());
    expect(await drive.startToken()).toBe("changes-start");
    await drive.children("selected-folder", "files-page");
    await drive.changes("changes-start");
    const [start, files, changes] = requests;
    expect(start.pathname).toBe("/drive/v3/changes/startPageToken");
    expect(files.searchParams.get("corpora")).toBe("user");
    expect(files.searchParams.get("q")).toBe("'selected-folder' in parents and trashed = false");
    expect(files.searchParams.get("pageToken")).toBe("files-page");
    expect(files.searchParams.get("includeItemsFromAllDrives")).toBe("false");
    expect(changes.searchParams.get("spaces")).toBe("drive");
    expect(changes.searchParams.get("pageToken")).toBe("changes-start");
    expect(changes.searchParams.get("includeItemsFromAllDrives")).toBe("false");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("requires a dedicated Drive OAuth client in beta", async () => {
  const drive = connectDrive({
    ...env, BETA_HOST: "alpha.beta.example", DRIVE_KIND: "my-drive", DRIVE_AUTH: "user_oauth",
    GOOGLE_OAUTH_CLIENT_ID: "login-client", GOOGLE_OAUTH_CLIENT_SECRET: "login-secret",
    GOOGLE_DRIVE_REFRESH_TOKEN: "refresh",
  }, new Budget());
  await expect(drive.startToken()).rejects.toThrow(/GOOGLE_DRIVE_OAUTH_CLIENT/);
});

test.each([false, true])("user_oauth caches a separate token (Drive credentials: %s)", async (dedicated) => {
  await env.DB.prepare("INSERT INTO drive_token VALUES (1, ?, ?)").bind("stale-service-account", Date.now() / 1000 + 3600).run();
  let rejected = false;
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    const parsed = new URL(request.url);
    if (parsed.origin === "https://oauth2.googleapis.com") {
      const params = new URLSearchParams(await request.text());
      expect(params.get("grant_type")).toBe("refresh_token");
      expect(params.get("refresh_token")).toBe("user-refresh");
      expect(params.get("client_id")).toBe(dedicated ? "drive-client" : "client");
      expect(params.get("client_secret")).toBe(dedicated ? "drive-secret" : "secret");
      return Response.json({ access_token: "user-access", expires_in: 3600 });
    }
    expect(request.headers.get("Authorization")).toBe("Bearer user-access");
    expect(parsed.searchParams.get("driveId")).toBe("synthetic-drive");
    if (rejected) return new Response(null, { status: 401 });
    return Response.json({ files: [] });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    const userEnv = {
      ...env, DRIVE_ID: "synthetic-drive", DRIVE_AUTH: "user_oauth",
      GOOGLE_OAUTH_CLIENT_ID: "client", GOOGLE_OAUTH_CLIENT_SECRET: "secret",
      GOOGLE_DRIVE_REFRESH_TOKEN: "user-refresh",
      ...(dedicated && { GOOGLE_DRIVE_OAUTH_CLIENT_ID: "drive-client", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-secret" }),
    };
    const connect = () => connectDrive(userEnv, new Budget());
    expect(await connect().children("folder")).toEqual({ files: [] });
    const row = await env.DB.prepare("SELECT * FROM drive_user_token").first();
    expect(row).toMatchObject({ key: expect.stringMatching(/^[a-f0-9]{64}$/), access_token: "user-access" });
    expect(fetcher).toHaveBeenCalledTimes(2);
    await connect().children("folder");
    expect(fetcher).toHaveBeenCalledTimes(3);
    await env.DB.prepare("UPDATE drive_user_token SET expires_at = ?").bind(Math.floor(Date.now() / 1000) + 60).run();
    const drive = connect();
    await drive.children("folder");
    expect(fetcher).toHaveBeenCalledTimes(5);
    rejected = true;
    await expect(drive.children("folder")).rejects.toThrow("HTTP 401");
    expect(await env.DB.prepare("SELECT * FROM drive_user_token").first()).toBeNull();
    rejected = false;
    await drive.children("folder");
    expect(fetcher).toHaveBeenCalledTimes(8);
    expect(await env.DB.prepare("SELECT access_token FROM drive_token").first("access_token")).toBe("stale-service-account");
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([
  ["invalid_grant", "更新トークンが失効したか取り消された"],
  ["invalid_client", "クライアント ID か秘密が違う"],
  ["unauthorized_client", "このクライアントには更新トークンを使う許可がない"],
  ["unknown", "Google token endpoint returned HTTP 400"],
])("user_oauth reports a safe sync error for %s", async (error, reason) => {
  vi.stubGlobal("fetch", async () => Response.json({ error, error_description: "synthetic-sensitive" }, { status: 400 }));
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const budget = new Budget();
    const drive = connectDrive({
      ...env, DRIVE_AUTH: "user_oauth", GOOGLE_DRIVE_REFRESH_TOKEN: "refresh",
      GOOGLE_DRIVE_OAUTH_CLIENT_ID: "drive-client", GOOGLE_DRIVE_OAUTH_CLIENT_SECRET: "drive-secret",
    }, budget);
    await sync(env.DB, drive, "folder", budget);
    const message = `Sync failed: ${reason}`;
    expect(await state()).toMatchObject({ failures: 1, last_error: message });
    expect(logged.mock.calls).toEqual([[message]]);
    expect(await env.DB.prepare("SELECT json_extract(value, '$.reason') AS reason FROM config WHERE key = 'sync_health'")
      .first("reason")).toBe(error === "unknown" ? "drive" : "relogin");
  } finally {
    logged.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("user_oauth rejects a missing refresh token", async () => {
  const drive = connectDrive({
    ...env, DRIVE_AUTH: "user_oauth",
    GOOGLE_OAUTH_CLIENT_ID: "client", GOOGLE_OAUTH_CLIENT_SECRET: "secret",
  }, new Budget());
  await expect(drive.children("folder")).rejects.toThrow(/GOOGLE_DRIVE_REFRESH_TOKEN/);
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

  const devToken = await issue("agent:grok:dev");
  for (const index of [0, 7]) {
    const { name, arguments: args } = queries[index];
    const response = await send(rpc("tools/call", { name, arguments: args }), devToken);
    expect(response.status).toBe(200);
    const { result } = await response.json<{ result: { content: { text: string }[]; isError?: boolean } }>();
    expect({ isError: !!result.isError, payload: JSON.parse(result.content[0].text) }).toEqual(golden[index]);
  }
});

const member = "KT-9001";
const writeReport = "karte_write_report";
const writeNote = "karte_write_note";
const report = { member_id: member, date: "2028-02-29", content: "# 合成日報\n\nREPORT_TEST_812\n", tags: [" 合成　資料 ", "Daily"] };

async function writer(linked: string | null = member, overrides = {}, actor = linked === null ? "agent:grok:shared" : agent) {
  const grant = { sensitivity_ceiling: "internal", projects: ["*"], capabilities: ["read", "search", "write"], ...overrides };
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'")
    .bind(JSON.stringify({ protocol_version: "1.0", actors: { [actor]: grant } })).run();
  if (linked === null) {
    await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'").bind(JSON.stringify(grokPolicy)).run();
  }
  const token = await issue(actor, linked);
  return async (name: string, args: object, testEnv = env) => {
    const response = await mcp(new Request("https://worker.test/mcp", {
      method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
      body: JSON.stringify(rpc("tools/call", { name, arguments: args })),
    }), { ...testEnv, DRIVE_ROOT_FOLDER_ID: root });
    const { result } = await response.json<{ result: { isError?: boolean; content: { text: string }[] } }>();
    return { failed: result.isError ?? false, value: result.content[0].text.startsWith("{") ? JSON.parse(result.content[0].text) : result.content[0].text };
  };
}

async function mockDrive(drive: FakeDrive) {
  await env.DB.prepare("INSERT INTO drive_token VALUES (1, 'synthetic-access', ?)").bind(Date.now() / 1000 + 3600).run();
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    const { pathname, searchParams } = new URL(url);
    const id = pathname.split("/")[searchParams.get("uploadType") ? 5 : 4];
    expect(searchParams.get("supportsAllDrives")).toBe("true");
    const type = request.headers.get("Content-Type");
    if (request.method === "POST" && searchParams.get("uploadType") === "multipart") {
      expect(type).toMatch(/^multipart\/related; boundary=/);
      const boundary = type!.split("boundary=")[1];
      const [, metadata, media] = decode(await request.arrayBuffer()).split("--" + boundary);
      const [, json] = metadata.split("\r\n\r\n");
      const { name, parents, mimeType } = JSON.parse(json);
      expect(mimeType).toBe("text/markdown");
      expect(media).toMatch(/^\r\nContent-Type: text\/markdown\r\n\r\n/);
      const source = media.slice(media.indexOf("\r\n\r\n") + 4, -2);
      return Response.json(await drive.createMarkdown(parents[0], name, encode(source).buffer));
    }
    if (request.method === "PATCH") {
      expect(searchParams.get("uploadType")).toBe("media");
      expect(type).toBe("text/markdown");
      return Response.json(await drive.updateMarkdown(id, await request.arrayBuffer()));
    }
    if (request.method === "POST") {
      expect(pathname).toBe("/drive/v3/files");
      const { name, parents, mimeType } = await request.json<{ name: string; parents: string[]; mimeType: string }>();
      expect(mimeType).toBe(folderMime);
      return Response.json(await drive.createFolder(parents[0], name));
    }
    if (pathname === "/drive/v3/changes") {
      expect(searchParams.get("driveId")).toBe(env.DRIVE_ID);
      expect(searchParams.get("includeItemsFromAllDrives")).toBe("true");
      const page = await drive.changes(searchParams.get("pageToken")!);
      if (!searchParams.get("fields")?.includes("changeType")) {
        page.changes = page.changes?.map(change => change.changeType === "drive" ? {} : change);
      }
      return Response.json(page);
    }
    if (searchParams.get("alt") === "media") {
      const bytes = drive.bodies.get(id)!;
      return new Response(await drive.download(id, 0, bytes.length));
    }
    if (id) return Response.json(await drive.file(id));
    const match = /^'([^']+)' in parents and trashed = false and name = '([^']+)'$/.exec(searchParams.get("q") ?? "");
    expect(match).not.toBeNull();
    return Response.json(await drive.namedChildren(match![1], match![2]));
  });
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
}

test("requires a KTG assignment for Gemini CLI tokens and audits an authenticated note", async () => {
  const actor = "agent:gemini:cli";
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'").bind(JSON.stringify({
    protocol_version: "1.0", actors: { [actor]: { sensitivity_ceiling: "internal", projects: ["agents"], capabilities: ["write"] } },
  })).run();
  const token = await issue(actor, null);
  for (const invalid of [null, "KTM-0001"]) {
    await env.DB.prepare("UPDATE agent_tokens SET member_id = ? WHERE agent = ?").bind(invalid, actor).run();
    expect((await send(rpc("tools/list", {}), token)).status).toBe(401);
  }
  await env.DB.prepare("DELETE FROM agent_tokens WHERE agent = ?").bind(actor).run();
  const ktg = "KTG-0001";
  const call = await writer(ktg, {}, actor);
  const drive = new FakeDrive();
  await mockDrive(drive);
  try {
    const note = { member_id: ktg, slug: "gemini-cli-test", content: "Gemini CLI synthetic note" };
    const path = "content/agents/KTG-0001/notes/gemini-cli-test.md";
    expect(await call(writeNote, { ...note, member_id: member })).toMatchObject({
      failed: true, value: { status: "denied", code: "member_mismatch" },
    });
    expect(await call(writeNote, note)).toMatchObject({ failed: false, value: { action: "created", relative_path: path } });
    expect(await env.AUDIT.prepare("SELECT actor_id, member_id, self_declared, path FROM write_audit_events WHERE status = 'ok'").first())
      .toEqual({ actor_id: actor, member_id: ktg, self_declared: 0, path });
  } finally {
    vi.unstubAllGlobals();
  }
});

test("creates and indexes a report, audits its hash, and requires the current base for updates", async () => {
  const call = await writer();
  const drive = new FakeDrive();
  const fetcher = await mockDrive(drive);
  try {
    expect(await call(writeReport, { ...report, base_sha256: "0".repeat(64), change_summary: "Update the report." })).toMatchObject({
      failed: true, value: { status: "conflict", code: "conflict" },
    });
    expect(drive.files.size).toBe(0);
    await env.AUDIT.prepare("DELETE FROM write_audit_events").run();

    const doc_id = "report-KT-9001-2028-02-29";
    const relative_path = "content/agents/KT-9001/reports/2028-02-29.md";
    const { failed, value: created } = await call(writeReport, report);
    expect(failed).toBe(false);
    expect(created).toMatchObject({ status: "ok", action: "created", doc_id, relative_path });
    const [bytes] = drive.bodies.values();
    expect(created.sha256).toBe(await sha256(bytes));
    const parsed = frontmatter(decode(bytes))!;
    const { created_at, updated_at, doc_id: parsedID, title, tags, printout, ...fields } = parsed.data;
    expect(created_at).toBe(updated_at);
    expect(updated_at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(printout).toBe("infinite");
    const tagText = Array.isArray(tags) ? tags.join(",") : String(tags ?? "");
    expect({
      result: { ...created, sha256: "" },
      doc_id: parsedID,
      body: parsed.body,
      title,
      tags: tagText.split(",").map(tag => tag.trim()).join(","),
      fields,
    }).toEqual({
      ...goReport,
      title: member + " の日報 " + report.date,
      fields: { ...goReport.fields, author: member, actor: agent, self_declared: false,
        provenance: { ...goReport.fields.provenance, actor: agent } },
    });
    expect((await call("karte_search", { query: "REPORT_TEST_812" })).value.results).toEqual([expect.objectContaining({ doc_id })]);
    expect((await call("karte_read", { doc_id })).value.document).toMatchObject({ doc_id, sha256: created.sha256 });
    expect((await env.AUDIT.prepare("SELECT operation, status, path, sha256, member_id, self_declared FROM write_audit_events").all()).results)
      .toEqual([{ operation: "write", status: "ok", path: relative_path, sha256: created.sha256, member_id: member, self_declared: 0 }]);

    for (const base of [{}, { base_sha256: "0".repeat(64), change_summary: "Update the report." }]) {
      expect(await call(writeReport, { ...report, ...base })).toEqual({
        failed: true, value: { status: "conflict", code: "conflict", sha256: created.sha256 },
      });
    }
    const updated = await call(writeReport, { ...report, content: "REPORT_UPDATED_812", base_sha256: created.sha256, change_summary: "Update the report." });
    expect(updated).toMatchObject({ failed: false, value: { action: "updated", doc_id } });
    expect(updated.value.sha256).not.toBe(created.sha256);
    expect((await call("karte_read", { doc_id })).value.document).toMatchObject({ sha256: updated.value.sha256 });
    expect(frontmatter(decode([...drive.bodies.values()][0]))?.data.created_at).toBe(parsed.data.created_at);
    expect(fetcher.mock.calls.length).toBeLessThan(50);
  } finally {
    vi.unstubAllGlobals();
  }
});

test("lists the write tools for a grant with write capability", async () => {
  const grant = { projects: ["agents"], capabilities: ["write"], sensitivity_ceiling: "internal" };
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'")
    .bind(JSON.stringify({ protocol_version: "1.0", actors: { [agent]: grant } })).run();
  const reply = await (await send(rpc("tools/list"), await issue(agent, member))).json<{ result: { tools: unknown[] } }>();
  expect(reply.result.tools).toMatchObject([writeReport, writeNote, "karte_edit", "karte_supersede"].map(name => ({
    name, inputSchema: { required: expect.arrayContaining(["member_id"]), properties: { member_id: { pattern: "^KT[MGO]?-[0-9]{4}$" } } },
    annotations: { destructiveHint: true, readOnlyHint: false, openWorldHint: false },
  })));
});

test("rejects bad arguments, unsafe paths and another member", async () => {
  const call = await writer();
  const cases = [
    [writeReport, { ...report, unknown: 1 }],
    [writeReport, { ...report, content: "青".repeat(90_000) }],
    [writeReport, { ...report, date: "2027-02-29" }],
    [writeReport, { ...report, date: "0000-01-01" }],
    [writeReport, { ...report, content: "---\ntitle: fake\n---\nbody" }],
    [writeNote, { member_id: member, slug: "a\n", content: "body" }],
    ...["../outside", "a/../b", ".trash", ".karte", ".mdsys"].map(slug => [writeNote, { member_id: member, slug, content: "body" }] as const),
  ] as const;
  for (const [name, args] of cases) {
    expect(await call(name, args)).toEqual({ failed: true, value: { status: "invalid", code: "invalid_arguments" } });
  }
  expect(await call(writeReport, { ...report, member_id: "KT-9002" })).toEqual({
    failed: true, value: { status: "denied", code: "member_mismatch" },
  });
});

test.each([
  { projects: ["different"] }, { denied_tags: ["daily"] }, { allowed_tags: ["different"] },
  { provenance_types: ["imported"] }, { capabilities: ["read"] },
])("checks the write policy %j", async overrides => {
  const call = await writer(member, overrides);
  expect(await call(writeReport, report)).toEqual({ failed: true, value: { status: "denied", code: "unauthorized" } });
});

test("tells the writer to lower sensitivity when the policy ceiling is lower", async () => {
  const call = await writer(member, { sensitivity_ceiling: "public" });
  const result = await call(writeReport, report);
  expect(result).toMatchObject({ failed: true, value: { status: "denied", code: "unauthorized" } });
  expect((result.value as { reason: string }).reason).toContain("public");
});

test.each([
  [writeReport, report, "reports/2028-02-29.md"],
  [writeNote, { member_id: member, slug: "synthetic-note", content: "Note body" }, "notes/synthetic-note.md"],
] as const)("%s accepts a shared token and audits the member claim", async (name, args, suffix) => {
  const call = await writer(null);
  const { member_id, ...missing } = args;
  expect(await call(name, missing)).toEqual({ failed: true, value: "invalid arguments: member_id: required" });
  expect(await call(name, { ...args, member_id: "KT-9001\n" })).toEqual({
    failed: true, value: { status: "invalid", code: "invalid_arguments" },
  });
  await env.DB.prepare("INSERT INTO config VALUES ('members', ?)").bind(JSON.stringify([member_id])).run();
  expect(await call(name, { ...args, member_id: "KT-9002" })).toEqual({
    failed: true, value: { status: "denied", code: "unknown_member" },
  });
  expect(await call(name, { ...args, sensitivity: "confidential" })).toMatchObject({ failed: true });

  const drive = new FakeDrive();
  await mockDrive(drive);
  try {
    const path = `content/agents/${member_id}/${suffix}`;
    expect(await call(name, args)).toMatchObject({ failed: false, value: { relative_path: path } });
    const [bytes] = drive.bodies.values();
    expect(frontmatter(decode(bytes))?.data).toMatchObject({
      actor: "agent:grok:shared", author_id: member_id, self_declared: true,
    });
    expect((await env.AUDIT.prepare(
      "SELECT actor_id, member_id, self_declared, path FROM write_audit_events WHERE status = 'ok'",
    ).all()).results).toEqual([{ actor_id: "agent:grok:shared", member_id, self_declared: 1, path }]);
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([null, "KTO-0001"])("Grok tokens cannot write as a ChatGPT OAuth member (linked member: %s)", async linked => {
  const call = await writer(linked);
  const member_id = "KTO-0001";
  await env.DB.prepare("INSERT INTO config VALUES ('members', ?)").bind(JSON.stringify([member_id])).run();
  expect(await call(writeReport, { ...report, member_id })).toEqual({
    failed: true, value: { status: "denied", code: "member_mismatch" },
  });
});

test("serializes writes and preserves reads when Drive refuses an upload", async () => {
  const call = await writer();
  const drive = new FakeDrive();
  drive.put("existing", markdown("existing"));
  await drive.tick();
  const fetcher = await mockDrive(drive);
  const fetchDrive = fetcher.getMockImplementation()!;
  let unblock!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { unblock = resolve; });
  const uploading = new Promise<void>(resolve => { entered = resolve; });
  fetcher.mockImplementation(async (url, init) => {
    if (url.includes("uploadType=multipart")) {
      entered();
      await waiting;
      return new Response(null, { status: 403 });
    }
    return fetchDrive(url, init);
  });
  const note = { member_id: member, slug: "synthetic-note", content: "Note body" };
  try {
    const first = call(writeNote, note);
    await uploading;
    try {
      expect(await call(writeNote, note)).toEqual({ failed: true, value: { status: "busy", code: "busy" } });
    } finally {
      unblock();
    }
    expect(await first).toMatchObject({ failed: true, value: { status: "denied", code: "drive_write_forbidden", reason: expect.any(String) } });
    expect((await call("karte_read", { doc_id: "existing" })).value.status).toBe("ok");
    expect(await paths()).toEqual(["content/existing.md"]);
    fetcher.mockImplementation(fetchDrive);
    expect(await call(writeNote, note)).toMatchObject({
      failed: false, value: { relative_path: "content/agents/KT-9001/notes/synthetic-note.md" },
    });
    const [bytes] = [...drive.bodies.values()].slice(1);
    expect(frontmatter(decode(bytes))?.data).toMatchObject({ kind: "note", author_id: member });
  } finally {
    unblock();
    vi.unstubAllGlobals();
  }
});

test("rebuilds the index when the configured root changes", async () => {
  const drive = new FakeDrive();
  drive.put("old", markdown("old"));
  await drive.tick();
  expect(await paths()).toEqual(["content/old.md"]);

  drive.folder("new-root", "shared-drive");
  drive.put("new", markdown("new"), "new-root");
  await sync(env.DB, drive, "new-root");
  expect(await paths()).toEqual(["content/new.md"]);
  expect(await env.DB.prepare("SELECT root_id FROM sync_state").first("root_id")).toBe("new-root");
  expect(drive.starts).toBe(2);
});

test("upgrades an M1 database without discarding the existing index or token", async () => {
  await reset();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS.slice(0, 1));
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS.slice(0, 1));
  await env.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'").bind(JSON.stringify(policy)).run();
  const bytes = new Uint8Array(32);
  const token = agent + "." + "A".repeat(43);
  await env.DB.prepare("INSERT INTO agent_tokens VALUES (?, ?, ?, NULL)").bind(agent, await sha256(bytes), fixed).run();
  await env.DB.prepare("INSERT INTO folders VALUES (?, 'content')").bind(root).run();

  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS);
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS);
  // The previous release uses a positional insert while the new Worker is rolling out.
  await env.AUDIT.prepare("INSERT INTO audit_events VALUES ('1.0', 'old-event', 'correlation', 'tool', NULL, 'hash', 'read', 'ok', 1, NULL, ?)").bind(fixed).run();
  expect(await env.DB.prepare("SELECT root_id FROM sync_state").first("root_id")).toBe(root);
  expect(await env.DB.prepare("SELECT id FROM folders WHERE path = 'content'").first("id")).toBe(root);
  expect((await send(rpc("ping"), token)).status).toBe(200);
});

test("syncs a written note after an M1 upgrade and advances past a shared drive change", async () => {
  await reset();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS.slice(0, 1));
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS.slice(0, 1));
  await env.DB.prepare("INSERT INTO folders VALUES (?, 'content')").bind(root).run();
  await env.DB.prepare("UPDATE sync_state SET generation = 1, rebuild = 0, page_token = 'm1', last_scan_at = ?")
    .bind(new Date().toISOString()).run();
  const drive = new FakeDrive();
  drive.put("m1-doc", markdown("m1-doc"));
  await seedOldDoc("m1-doc", "content/m1-doc.md", "Synthetic body\n");
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS);
  await applyD1Migrations(env.AUDIT, env.AUDIT_MIGRATIONS);
  expect(await env.DB.prepare("PRAGMA foreign_keys").first("foreign_keys")).toBe(1);

  const call = await writer();
  const fetcher = await mockDrive(drive);
  try {
    await drive.tick();
    expect(await state()).toMatchObject({ generation: 2, scanning: 0, failures: 0 });
    const { failed, value: note } = await call(writeNote, { member_id: member, slug: "cron-test", content: "Before cron" });
    expect(failed).toBe(false);
    const file = [...drive.files.values()].find(file => file.name === "cron-test.md")!;
    drive.put(file.id, markdown(note.doc_id, "Refreshed by cron"), file.parents![0], file.name);
    const changes = [...drive.files.values()].filter(file => file.id !== "m1-doc").map(file => ({ fileId: file.id, file }));
    drive.page = { newStartPageToken: "after-note", changes: [{ changeType: "drive" }, ...changes] };
    const cronEnv = { ...env, DRIVE_ROOT_FOLDER_ID: root };
    await worker.scheduled({} as ScheduledController, cronEnv);
    expect(await state()).toMatchObject({ generation: 2, scanning: 0, failures: 0, last_error: null });
    const changesURL = fetcher.mock.calls.map(([url]) => new URL(url)).find(url => url.pathname === "/drive/v3/changes");
    expect(changesURL?.searchParams.get("pageSize")).toBe("5");
    expect(changesURL?.searchParams.get("fields")).toContain("changes(changeType,fileId,");
    expect((await call("karte_read", { doc_id: "m1-doc" })).value.document.body).toBe("Synthetic body\n");
    expect(await env.DB.prepare("SELECT page_token, rebuild FROM sync_state").first())
      .toEqual({ page_token: "after-note", rebuild: 0 });
    expect((await call("karte_search", { query: "Refreshed by cron" })).value.results)
      .toEqual([expect.objectContaining({ doc_id: note.doc_id, relative_path: note.relative_path })]);
    expect((await call("karte_read", { doc_id: note.doc_id })).value.document.body).toBe("Refreshed by cron\n");

    const downloads = drive.downloads.length;
    drive.files.get(file.id)!.modifiedTime = "2026-12-01T01:00:00Z";
    drive.page = { newStartPageToken: "after-touch", changes: [{}, { fileId: file.id, file: drive.files.get(file.id) }] };
    await worker.scheduled({} as ScheduledController, cronEnv);
    expect((await state())?.failures).toBe(0);
    expect(drive.downloads).toHaveLength(downloads);
    expect((await call("karte_read", { doc_id: note.doc_id })).value.document.updated_at).toBe("2026-12-01T01:00:00Z");
  } finally {
    vi.unstubAllGlobals();
  }
});

test("indexes the other queued files and records a safe reason when a file fails", async () => {
  const drive = new FakeDrive();
  for (const id of ["bad", "one", "two", "three", "four", "five"]) drive.put(id, markdown(id));
  const download = drive.download.bind(drive);
  const failing = vi.spyOn(drive, "download").mockImplementation(async (id, offset, length) => {
    if (id === "bad") {
      throw new Error("D1_ERROR: UNIQUE constraint failed: search_bodies.drive_file_id https://example.invalid/?token=synthetic");
    }
    return download(id, offset, length);
  });
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await drive.tick();
    expect(await paths()).toEqual(["content/four.md", "content/one.md", "content/three.md", "content/two.md"]);
    expect(await env.DB.prepare("SELECT id FROM pending_files ORDER BY seq").all()).toMatchObject({
      results: [{ id: "five" }, { id: "bad" }],
    });
    const reason = "Sync failed: D1 UNIQUE constraint failed";
    expect(await env.DB.prepare("SELECT json_extract(value, '$.reason') AS reason FROM config WHERE key = 'sync_health'")
      .first("reason")).toBe("other");
    expect(await state()).toMatchObject({ failures: 1, last_error: reason });
    expect(logged.mock.calls).toEqual([[reason]]);
    failing.mockRestore();
    await drive.tick();
    expect(await paths()).toHaveLength(6);
    expect(await state()).toMatchObject({ scanning: 0, failures: 0, last_error: null });
  } finally {
    logged.mockRestore();
  }
});

test("logs a safe reason when the sync state table is unavailable", async () => {
  await env.DB.prepare("DROP TABLE sync_state").run();
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    await worker.scheduled({} as ScheduledController, env);
    expect(logged.mock.calls).toEqual([["Could not access sync state: D1 schema mismatch"]]);
  } finally {
    logged.mockRestore();
  }
});

test("indexes inbox messages and scopes MCP access to the exact sender", async () => {
  const grant = { ...policy.actors["agent:grok"], projects: ["agents", "inbox"] };
  await env.DB.prepare("UPDATE config SET value = ?").bind(JSON.stringify({
    ...policy, actors: { ...policy.actors, "agent:grok": grant },
  })).run();
  const drive = new FakeDrive();
  drive.folder("inbox", root);
  drive.folder("2026-12", "inbox");
  drive.folder("item", "2026-12");
  drive.folder("attachments", "item");
  const source = (sender: string) => `---
doc_id: private-message
project: inbox
from:
  id: ${sender}
untrusted: true
---
Synthetic inbox body
`;
  drive.put("message", source(agent), "item");
  drive.put("attachment", source(agent), "item");
  drive.put("nested", source(agent), "attachments", "message.md");
  drive.put("ordinary", "---\ndoc_id: ordinary\nproject: agents\n---\nSynthetic inbox body");
  await drive.tick();
  for (let i = 0; i < 15 && (await state())?.scanning; i++) await drive.tick();
  expect(await paths()).toEqual(["content/inbox/2026-12/item/message.md", "content/ordinary.md"]);
  expect(drive.downloads).not.toContain("attachment");
  expect(drive.downloads).not.toContain("nested");

  const otherAgent = "agent:grok:other";
  const [senderToken, otherToken] = await Promise.all([issue(), issue(otherAgent)]);
  const call = async (token: string, name: string, args: object) => {
    const response = await send(rpc("tools/call", { name, arguments: args }), token);
    const { result } = await response.json<{ result: { content: { text: string }[] } }>();
    return JSON.parse(result.content[0].text);
  };
  const search = (token: string) => call(token, "karte_search", { query: "Synthetic inbox body" });
  const read = (token: string, id = "private-message") => call(token, "karte_read", { doc_id: id });
  expect((await search(senderToken)).results.map((row: { doc_id: string }) => row.doc_id).sort())
    .toEqual(["ordinary", "private-message"]);
  expect((await search(otherToken)).results).toMatchObject([{ doc_id: "ordinary" }]);
  expect(await read(senderToken)).toMatchObject({ status: "ok", document: { body: "Synthetic inbox body\n" } });
  expect(await read(otherToken)).toEqual(await read(otherToken, "missing-message"));

  drive.put("message", source(otherAgent), "item");
  drive.page = { newStartPageToken: "after-inbox", changes: [{ fileId: "message", file: drive.files.get("message") }] };
  await drive.tick();
  expect((await read(senderToken)).status).toBe("denied");
  expect((await read(otherToken)).status).toBe("ok");
});

test("removes old inbox documents and schedules a rescan when adding sender IDs", async () => {
  await reset();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS.slice(0, 2));
  await seedOldDoc("message", "content/INBOX/message.md");
  await seedOldDoc("visible", "content/visible.md");
  await env.DB.prepare("UPDATE sync_state SET rebuild = 0").run();
  await applyD1Migrations(env.DB, env.DOC_MIGRATIONS);
  expect(await paths()).toEqual(["content/visible.md"]);
  expect(await env.DB.prepare("SELECT 1 FROM search_bodies WHERE drive_file_id = 'message'").first()).toBeNull();
  expect(await env.DB.prepare("SELECT sender_id FROM docs").first()).toEqual({ sender_id: null });
  expect(await env.DB.prepare("SELECT rebuild FROM sync_state").first()).toEqual({ rebuild: 1 });
});

test("syncs CSV as internal by default and updates visibility on description edits", async () => {
  const drive = new FakeDrive();
  drive.folder("data", root);
  drive.put("report", "---\ndoc_id: report\nproject: agents\n---\n\n@import content/data/table.csv");
  drive.put("table", "値\nSyntheticCsvCell", "data", "table.csv");
  drive.put("private", "PrivateCsvCell", "data", "private.csv");
  drive.files.get("private")!.description = "karte-web: public\nkarte-web: hidden";
  drive.put("large", "LargeCsvCell", "data", "large.csv");
  Object.assign(drive.files.get("large")!, { description: "karte-web: public", size: "999999" });
  drive.put("shortcut", "ShortcutCsvCell", "data", "shortcut.csv");
  Object.assign(drive.files.get("shortcut")!, {
    description: "karte-web: public", mimeType: "application/vnd.google-apps.shortcut",
  });
  drive.folder("inbox", root);
  drive.put("attachment", "InboxCsvCell", "inbox", "attachment.csv");
  drive.files.get("attachment")!.description = "karte-web: public";
  drive.folder("dot", root, ".dot");
  drive.put("dot-folder", "HiddenCsvCell", "dot", "table.csv");
  drive.put("dot-file", "HiddenCsvCell", "data", ".table.csv");
  await drive.tick();
  await drive.tick();
  await drive.tick();
  await drive.tick();
  expect(await paths()).toEqual(["content/report.md"]);
  expect(drive.downloads).toEqual(["report", "table"]);
  const files = () => env.DB.prepare("SELECT sensitivity, path, body, issue FROM csv_files ORDER BY path").all();
  expect((await files()).results).toEqual([
    { sensitivity: "public", path: "content/data/large.csv", body: null, issue: "size" },
    { sensitivity: "internal", path: "content/data/table.csv", body: "値\nSyntheticCsvCell", issue: null },
  ]);

  const markdown = new MarkdownIt({ html: false });
  useCsv(markdown);
  const render = (sensitivity: string) => renderNote(markdown, env.DB, root, {
    body: "@import content/data/table.csv\n\n@import content/data/private.csv",
    relative_path: "content/report.md", sensitivity,
  });
  expect(await render("internal")).toContain("<td>SyntheticCsvCell</td>");
  expect(await render("internal")).not.toContain("PrivateCsvCell");
  expect(await render("public")).not.toContain("<table");

  const token = await issue();
  const call = async (name: string, args: object) => {
    const response = await send(rpc("tools/call", { name, arguments: args }), token);
    const { result } = await response.json<{ result: { content: { text: string }[] } }>();
    return JSON.parse(result.content[0].text);
  };
  expect((await call("karte_search", { query: "SyntheticCsvCell" })).results).toEqual([]);
  expect((await call("karte_read", { doc_id: "table" })).document).toBeNull();
  expect((await call("karte_read", { doc_id: "report" })).document.body).toBe("@import content/data/table.csv");

  const table = drive.files.get("table")!;
  const editDescription = async (description?: string) => {
    table.description = description;
    table.version = String(Number(table.version) + 1);
    drive.page = { changes: [{ fileId: "table", file: table }], newStartPageToken: "edited" };
    await drive.tick();
  };
  await editDescription("Synthetic description\r\n  karte-web: public  ");
  expect(await render("public")).toContain("<td>SyntheticCsvCell</td>");
  await editDescription("Synthetic description mentions karte-web: public in a sentence.");
  expect(await render("public")).not.toContain("<table");
  expect(await render("internal")).toContain("<td>SyntheticCsvCell</td>");
  await editDescription("karte-web: public\nkarte-web: internal");
  expect(await render("public")).not.toContain("<table");
  await editDescription("karte-web: public");
  await editDescription();
  expect(await render("public")).not.toContain("<table");
  expect(await render("internal")).toContain("<td>SyntheticCsvCell</td>");
  await editDescription("karte-web: public");
  await editDescription("karte-web: confidential");
  expect(await render("public")).not.toContain("<table");
  expect(await render("internal")).not.toContain("<table");
  expect((await files()).results).toHaveLength(1);

  // A move or rename of a parent clears its old paths before the next full scan.
  const data = drive.files.get("data")!;
  data.name = "renamed";
  drive.page = { changes: [{ fileId: "data", file: data }], newStartPageToken: "moved" };
  await drive.tick();
  expect((await files()).results).toEqual([]);
  expect(await paths()).toEqual(["content/report.md"]);
});

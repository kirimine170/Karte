import { expect, test } from "vitest";
import type { Env } from "../src/shared";
import { validateHandle } from "../src/personal";
import { assertSecurity, complete, db, email, env, origin, request } from "./web-fixtures";

const other = "other@example.test";
const personal = { ...env, WEB_ALLOWED_DOMAINS: "", PERSONAL_ALLOWED_EMAILS: ` ${email.toUpperCase()} , ${other} ` };
const sharedEmail = { ...env, WEB_ALLOWED_DOMAINS: "", WEB_ALLOWED_EMAILS: email };

function browser(cookie: string, config: Env = personal) {
  return {
    get: (path: string) => request(path, { headers: { Cookie: cookie } }, config),
    post: (path: string, values: Record<string, string> = {}, source = origin) => request(path, {
      method: "POST", headers: { Cookie: cookie, Origin: source }, body: new URLSearchParams(values),
    }, config),
  };
}

function expectRedirect(response: Response, location: string, status = 302) {
  expect(response.status).toBe(status);
  expect(response.headers.get("Location")).toBe(location);
  assertSecurity(response);
}

async function sharedNote(id: string, title: string) {
  await db.DB.batch([
    db.DB.prepare(`INSERT INTO docs
      (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256, md5, size, body,
       title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation) VALUES
      (?1, 'content/shared.md', ?1, ?2, 'example', 'note', 'internal', '[]', '2026-01-02',
      '', '', 0, ?2, lower(?2), '[]', '[]', 'example', 'note', '2026-01-02', 0)`).bind(id, title),
    db.DB.prepare("INSERT INTO search_bodies VALUES (?, ?)").bind(id, title.toLowerCase()),
  ]);
}

test("serves the public guide without any document data", async () => {
  await sharedNote("shared-id", "SharedDocSecret");
  const { cookie } = await complete({}, personal);
  const reader = browser(cookie);
  expectRedirect(await reader.post("/onboarding", { handle: "my-notes" }), "/@my-notes", 303);
  expect((await reader.post("/@my-notes/new", { title: "PersonalDocSecret" })).status).toBe(303);
  for (const path of ["/", "/guide", "/connect"]) {
    const response = await request(path, undefined, personal);
    expect(response.status).toBe(200);
    assertSecurity(response);
    expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(response.headers.get("Content-Security-Policy")).toContain("img-src 'self'");
    const html = await response.text();
    for (const item of ["ChatGPT", "Claude", "Grok Bot", "Muse", origin + "/mcp", "Google でログインしてはじめる",
      "① 接続先をコピー", "② AI の設定画面でつなぐ", "③ 接続テストをする", "コピー",
      '<script src="/assets/guide.js" defer></script>']) expect(html).toContain(item);
    expect(html).not.toMatch(/OAuth|Bearer|トークン|SharedDocSecret|PersonalDocSecret|my-notes/i);
  }
  for (const ai of ["chatgpt", "claude", "grok", "muse"]) {
    const html = await (await request("/guide?ai=" + ai)).text();
    expect(html).toContain(`id="ai-${ai}">`);
    expect(html.match(/id="ai-[a-z]+" hidden/g)).toHaveLength(3);
    const panel = html.split(`id="ai-${ai}">`)[1].split(/<div id="ai-|<h3>/)[0];
    expect(panel).toContain(`<img src="/assets/guide/${ai}`);
    expect(panel).toContain('target="_blank" rel="noopener noreferrer"');
  }
  const script = await request("/assets/guide.js", undefined, personal);
  expect(script.status).toBe(200);
  expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  assertSecurity(script);
  expect(await script.text()).toContain("navigator.clipboard.writeText");
  const disabled = await request("/assets/guide.js", undefined, { ...personal, PERSONAL_ALLOWED_EMAILS: "" });
  expect(disabled.status).toBe(404);
  assertSecurity(disabled);
  const wrongHost = await request("/guide", undefined, { ...personal, BETA_HOST: "beta.example.test" });
  expect(wrongHost.status).toBe(404);
  assertSecurity(wrongHost);
});

test("serves only local guide screenshots through the same web host checks", async () => {
  const html = await (await request("/guide")).text();
  const paths = [...html.matchAll(/<img src="([^"]+)"/g)].map(match => match[1]);
  expect(new Set(paths).size).toBe(10);
  for (const path of paths) {
    expect(path).toMatch(/^\/assets\/guide\/[a-z-]+\.webp$/);
    const asset = await request(path);
    expect(asset.status, path).toBe(200);
    expect(asset.headers.get("Content-Type")).toBe("image/webp");
    const bytes = new Uint8Array(await asset.arrayBuffer());
    expect(new TextDecoder().decode(bytes.slice(8, 12))).toBe("WEBP");
  }
  expect((await request(paths[0], undefined, { ...env, WEB_HOST: "" })).status).toBe(404);
  expect((await request(paths[0], undefined, { ...env, BETA_HOST: "other.example.test" })).status).toBe(404);
  expect((await request("/assets/guide/missing.webp")).status).toBe(404);
  const { cookie } = await complete({}, personal);
  expect((await browser(cookie).get("/onboarding")).headers.get("Content-Security-Policy")).not.toContain("img-src");
});

test("validates and normalizes IDs", () => {
  for (const [input, expected] of [["abc", "abc"], [" A-9 ", "a-9"], ["1".repeat(32), "1".repeat(32)]]) {
    expect(validateHandle(input)).toEqual({ handle: expected });
  }
  for (const input of ["ab", "a".repeat(33), "-abc", "abc-", "a--b", "a_b", "Karte", "日本語", "ab/c", "a b",
    " ADMIN ", "guide", "gUide", "well-known"]) {
    expect(validateHandle(input).error).toMatch(/．$/);
  }
});

test.each([
  ["personal", personal, { hd: undefined }, "/onboarding"],
  ["domain", env, {}, "/"],
  ["email", sharedEmail, { hd: undefined }, "/"],
] as const)("registers a workspace after %s login", async (_kind, config, claims, firstPage) => {
  const { response, cookie } = await complete({ email: email.toUpperCase(), ...claims }, config);
  expectRedirect(response, firstPage);
  const reader = browser(cookie, config);
  expectRedirect(await reader.get("/register"), "/onboarding");
  const form = await reader.get("/onboarding");
  expect(form.status).toBe(200);
  expect(await form.text()).toContain(origin + "/@&lt;id&gt;");
  const invalid = await reader.post("/onboarding", { handle: 'a"<b' });
  expect(invalid.status).toBe(400);
  expect(await invalid.text()).toContain('value="a&quot;&lt;b"');
  const duplicate = await reader.post("/onboarding", { handle: "AdMiN" });
  expect(duplicate.status).toBe(400);
  expect(await duplicate.text()).toContain("予約されています");
  expectRedirect(await reader.post("/onboarding", { handle: " My-Notes " }), "/@my-notes", 303);
  expect(await db.DB.prepare("SELECT email, handle FROM personal_users").first()).toEqual({ email, handle: "my-notes" });
  expectRedirect(await reader.get("/onboarding"), "/@my-notes");
  expectRedirect(await reader.post("/onboarding", { handle: "unchanged" }), "/@my-notes", 303);
  const home = await reader.get("/@my-notes");
  expect(home.status).toBe(200);
  const html = await home.text();
  expect(html).toContain("新しいノート");
  expect(html).toContain('href="/guide">AI とつなぐ');
  const guide = await (await reader.get("/guide")).text();
  expect(guide).toContain('href="/@my-notes"');
  expect(guide).toContain("を開く");
  if (firstPage === "/") {
    expect(html).toContain('href="/">共有 Karte');
    expect(guide).toContain("共有 Karte を開く");
    expect(await (await reader.get("/")).text()).toContain('href="/@my-notes">個人 Karte');
  } else {
    expect(guide).not.toContain("共有 Karte を開く");
    expectRedirect(await reader.get("/"), "/@my-notes");
    expectRedirect(await reader.get("/doc/shared"), "/@my-notes");
    expectRedirect((await complete({}, config)).response, "/@my-notes");
  }
});

test("returns to the requested page after login and rejects unsafe redirects and unlisted users", async () => {
  for (const path of ["/@hello?q=one%20two", "/onboarding", "/register", "/@hello/doc/example/edit"]) {
    expectRedirect(await request(path, undefined, personal), "/auth/login?next=" + encodeURIComponent(path));
    expectRedirect((await complete({}, personal, undefined, false, path)).response, path);
  }
  for (const next of ["//evil.test", "/\\evil.test", "https://evil.test", "/\r\nLocation: https://evil.test",
    "/%2fevil.test", "/%255cevil.test", "/@hello%2fhidden", "/@hello%00", "/auth/logout",
    "/auth/%6cogout", "/guide/../auth/logout", "/" + "x".repeat(512), "/a/..//evil.test"]) {
    expectRedirect((await complete({}, personal, undefined, false, next)).response, "/onboarding");
  }
  expectRedirect((await complete({}, personal, undefined, false, "/onboarding?q=日本語")).response,
    "/onboarding?q=%E6%97%A5%E6%9C%AC%E8%AA%9E");
  expect((await complete({ email: "unlisted@example.test" }, personal)).response.status).toBe(403);
  const reader = browser((await complete({}, personal)).cookie);
  expectRedirect(await reader.get("/"), "/onboarding");
  expectRedirect(await reader.get("/doc/shared"), "/onboarding");
  expectRedirect(await request("/doc/shared", undefined, personal), "/auth/login");
  expect((await reader.get("/@hello")).status).toBe(404);
});

test("scopes notes and mutations to their owner", async () => {
  const reader = browser((await complete({}, personal)).cookie);
  const second = browser((await complete({ email: other }, personal)).cookie);
  expect((await reader.post("/onboarding", { handle: "first" }, "https://foreign.test")).status).toBe(403);
  expectRedirect(await reader.post("/onboarding", { handle: "first" }), "/@first", 303);
  const conflict = await second.post("/onboarding", { handle: "FIRST" });
  expect(conflict.status).toBe(409);
  const conflictForm = await conflict.text();
  expect(conflictForm).toContain('value="FIRST"');
  expect(conflictForm).toContain("この ID はすでに使われています．");
  expectRedirect(await second.post("/onboarding", { handle: "second" }), "/@second", 303);
  const secondNote = await second.post("/@second/new", { title: "Second secret", body: "match" });
  const secondDoc = secondNote.headers.get("Location")!;
  expect(secondNote.status).toBe(303);

  const fresh = await reader.get("/@first/new");
  expect(fresh.status).toBe(200);
  expect(await fresh.text()).toContain('maxlength="200000"');
  expect((await reader.post("/@first/new", { title: " " })).status).toBe(400);
  expect((await reader.post("/@first/new", { title: "x".repeat(201) })).status).toBe(400);
  expect((await reader.post("/@first/new", { title: "x", body: "x".repeat(200001) })).status).toBe(400);
  const body = "## Note\n\n<script>secret</script>\n\n[bad](javascript:alert%281%29)\n\nMATCH 100%\n\n| Heading |\n| ---: |\n| Cell |";
  const created = await reader.post("/@first/new", { title: "First <note>", body });
  const doc = created.headers.get("Location")!;
  expect(doc).toMatch(/^\/@first\/doc\/[a-f0-9-]{36}$/);
  expectRedirect(created, doc, 303);
  const id = doc.split("/").at(-1)!;
  await sharedNote(id, "Shared secret");
  const shared = browser((await complete({}, env)).cookie, env);
  const sharedPage = await (await shared.get("/doc/" + id)).text();
  expect(sharedPage).toContain("Shared secret");
  expect(sharedPage).not.toMatch(/First|Second secret/);

  const view = await reader.get(doc);
  expect(view.status).toBe(200);
  assertSecurity(view);
  expect(view.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  const html = await view.text();
  for (const item of ["<h1>First &lt;note&gt;</h1>", "<h2>Note</h2>", "&lt;script&gt;secret", "/assets/print.js",
    'id="print"', `href="${doc}/edit"`, `action="${doc}/delete"`]) expect(html).toContain(item);
  expect(html).toContain('<th class="align-right">Heading</th>');
  expect(html).not.toMatch(/<script>|href="javascript:| style=|Second secret|Shared secret/);
  const search = await (await reader.get("/@first?q=match")).text();
  expect(search).toContain("First &lt;note&gt;");
  expect(search).not.toMatch(/Second secret|Shared secret/);
  expect(await (await reader.get("/@first?q=%25")).text()).toContain("First &lt;note&gt;");
  expect(await (await reader.get("/@first?q=_")).text()).not.toContain("First &lt;note&gt;");
  const escapedQuery = await (await reader.get("/@first?q=" + encodeURIComponent('"><script>'))).text();
  expect(escapedQuery).toContain('value="&quot;&gt;&lt;script&gt;"');
  expect(escapedQuery).not.toContain("<script>");
  expectRedirect(await reader.post("/theme", { next: doc + "?q=match", theme: "dark" }), doc + "?q=match", 303);

  for (const handle of ["second", "missing", "SECOND", "%73econd", "FIRST", "%66irst"]) {
    const home = "/@" + handle;
    const otherDoc = home + secondDoc.slice("/@second".length);
    for (const path of [home, home + "/new", otherDoc, otherDoc + "/edit", otherDoc + "/delete"]) {
      const denied = await reader.get(path);
      expect(denied.status).toBe(404);
      expect(await denied.text()).toBe("404");
    }
    for (const path of [home + "/new", otherDoc, otherDoc + "/delete"]) {
      expect((await reader.post(path, { title: "Try" })).status).toBe(404);
    }
  }
  const foreignId = secondDoc.split("/").at(-1)!;
  for (const path of [`/@first/doc/${foreignId}`, `/@first/doc/${foreignId}/edit`]) {
    expect((await reader.get(path)).status).toBe(404);
  }
  for (const path of [`/@first/doc/${foreignId}`, `/@first/doc/${foreignId}/delete`]) {
    expect((await reader.post(path, { title: "Try" })).status).toBe(404);
  }
  expect((await second.get(secondDoc)).status).toBe(200);
  for (const path of ["/onboarding", "/@first/new", doc, doc + "/delete"]) {
    const denied = await reader.post(path, { title: "Try" }, "https://foreign.test");
    expect(denied.status).toBe(403);
    assertSecurity(denied);
  }
  expect((await reader.get(doc + "/delete")).status).toBe(405);

  const edit = await (await reader.get(doc + "/edit")).text();
  expect(edit).toContain('value="First &lt;note&gt;"');
  expect(edit).toContain("&lt;script&gt;secret");
  expect((await reader.post(doc, { title: " ", body: "bad" })).status).toBe(400);
  expectRedirect(await reader.post(doc, { title: "Revised", body: "NEW body" }), doc, 303);
  expect(await (await reader.get("/@first?q=match")).text()).not.toContain("Revised");
  expect(await (await reader.get("/@first?q=new+body")).text()).toContain("Revised");
  expect(await (await reader.get(doc)).text()).toContain("NEW body");
  expectRedirect(await reader.post(doc + "/delete"), "/@first", 303);
  expect((await reader.post(doc + "/delete")).status).toBe(404);
  expect((await reader.get(doc)).status).toBe(404);
  expect((await second.get(secondDoc)).status).toBe(200);
  expect((await shared.get("/doc/" + id)).status).toBe(200);
});

test("rejects malformed and oversized note forms before writing", async () => {
  const { cookie } = await complete({}, personal);
  await browser(cookie).post("/onboarding", { handle: "my-notes" });
  for (const body of ["title=%", "title=%C0%AF", "title=ok&body=%FF", "title=one&title=two",
    "title=valid&body=" + "%E3%81%82".repeat(201000), new Uint8Array([116, 105, 116, 108, 101, 61, 255])]) {
    const rejected = await request("/@my-notes/new", {
      method: "POST", headers: { Cookie: cookie, Origin: origin, "Content-Type": "application/x-www-form-urlencoded" }, body,
    }, personal);
    expect(rejected.status).toBe(400);
    assertSecurity(rejected);
  }
  expect(await db.DB.prepare("SELECT count(*) FROM personal_docs").first()).toEqual({ "count(*)": 0 });
});

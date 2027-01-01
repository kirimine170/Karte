import { expect, test, vi } from "vitest";
import { sha256, type Env } from "../src/shared";
import { validateHandle } from "../src/personal";
import { keyLimit } from "../src/personal-keys";
import { assertSecurity, complete, db, email, env, getCookie, origin, request } from "./web-fixtures";

const setupNotice = "ID を登録すると，ここに自分の接続先 URL が表示されます．";
const other = "other@example.test";
const personal = { ...env, WEB_ALLOWED_DOMAINS: "", PERSONAL_ALLOWED_EMAILS: ` ${email.toUpperCase()} , ${other} ` };
const sharedEmail = { ...env, WEB_ALLOWED_DOMAINS: "", WEB_ALLOWED_EMAILS: email };
const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/;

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

function expectExternalScripts(html: string, ...paths: string[]) {
  expect(html.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi)).toEqual(
    ["/assets/theme.js", ...paths].map(path => `<script src="${path}" defer></script>`),
  );
  expect(html).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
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
  const introduction = await request("/", undefined, personal);
  expect(introduction.status).toBe(200);
  assertSecurity(introduction);
  const introductionHtml = await introduction.text();
  expect(introductionHtml).toContain('<div class="landing">');
  expect(introductionHtml).not.toMatch(/SharedDocSecret|PersonalDocSecret|my-notes/);
  for (const path of ["/guide", "/connect"]) {
    const response = await request(path, undefined, personal);
    expect(response.status).toBe(200);
    assertSecurity(response);
    expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    expect(response.headers.get("Content-Security-Policy")).toContain("img-src 'self'");
    const html = await response.text();
    for (const item of ["ChatGPT", "Claude", "Grok Bot", "Muse",
      "<title>Karte Personal | AI 接続ガイド</title>", "<h1>Karte Personal</h1>",
      'href="/auth/login">Google でログインしてはじめる',
      "Google でログインして " + setupNotice,
      "① 接続先を確認する", "② AI の設定画面でつなぐ", "③ 接続テストをする", "コピー",
      'readonly>Karte Personal で最近の記録を探して，タイトルを 3 件まで教えてください．</textarea>',
      '<script src="/assets/guide.js" defer></script>']) expect(html).toContain(item);
    expect(html).not.toContain(origin + "/mcp");
    expect(html).not.toContain("claude-tools.webp");
    expect(html).not.toContain("①に表示される自分の URL を使ってください．");
    for (const ai of ["chatgpt", "claude", "grok", "muse"]) {
      expect(html).toContain(`data-ai="${ai}" href="/guide?ai=${ai}"`);
    }
    expect(html).not.toMatch(/(?:id|data-copy)="(?:mcp-url|muse-prompt)"/);
    expect(html).not.toMatch(/共有 Karte|Karte Team を開く/);
    expect(html).not.toMatch(/OAuth|トークン|SharedDocSecret|PersonalDocSecret|my-notes/i);
  }
  for (const ai of ["chatgpt", "claude", "grok", "muse"]) {
    const html = await (await request("/guide?ai=" + ai)).text();
    expect(html).toContain(`id="ai-${ai}">`);
    expect(html.match(/id="ai-[a-z]+" hidden/g)).toHaveLength(3);
    const panel = html.split(`id="ai-${ai}">`)[1].split(/<div id="ai-|<h3>/)[0];
    expect(panel).toContain(`<img src="/assets/guide/${ai}`);
    expect(panel).toContain('target="_blank" rel="noopener noreferrer"');
    if (ai === "muse") {
      expect(panel).toContain("Google でログインして ID を登録すると，自分の URL が入った依頼文が表示されます．");
    }
    if (ai === "chatgpt" || ai === "claude") expect(panel).toContain("許可して Google でログイン");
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

test("guides every AI tab using the reader's ID registration status", async () => {
  const reader = browser((await complete({}, personal)).cookie);
  const tabs = [
    ["chatgpt", "<dt>Name</dt><dd>Karte Personal</dd>"],
    ["claude", "名前には <strong>Karte Personal</strong> と入力し"],
    ["grok", "「Name」は Karte Personal，"],
    ["muse", "Karte Personal というカスタムコネクターを作ってください．"],
  ] as const;
  const endpoint = origin + "/@my-notes/mcp";
  for (const state of ["visitor", "unregistered", "registered"] as const) {
    if (state === "registered") {
      expectRedirect(await reader.post("/onboarding", { handle: "my-notes" }), "/@my-notes", 303);
    }
    for (const [ai, name] of tabs) {
      const path = "/guide?ai=" + ai;
      const response = state === "visitor" ? await request(path, undefined, personal) : await reader.get(path);
      const html = await response.text();
      expect(html).toContain(`data-ai="${ai}" href="/guide?ai=${ai}" aria-current="true"`);
      const panel = html.split(`id="ai-${ai}">`)[1].split(/<div id="ai-|<h3>/)[0];
      if (ai !== "muse" || state === "registered") expect(panel).toContain(name);
      if (state === "registered") {
        expect(html).toContain(`id="mcp-url" rows="2" readonly>${endpoint}</textarea>`);
        const existing = {
          chatgpt: "①でコピーした URL",
          claude: "「Server URL」に①の URL を貼り付け",
          grok: "「Server URL」に①の URL を貼り付け",
          muse: "下の依頼文には①の URL が入っています．",
        };
        expect(panel).toContain(existing[ai]);
        if (ai === "muse") expect(panel).toContain(endpoint);
      } else {
        const register = state === "visitor" ? "Google でログインして ID を登録" : "ID を登録";
        const afterRegister = {
          chatgpt: "したら，①に表示される自分の URL を使います．",
          claude: "したら，①に表示される自分の URL を「Server URL」に貼り付け",
          grok: "したら，①に表示される自分の URL を「Server URL」に貼り付け",
          muse: "すると，自分の URL が入った依頼文が表示されます．",
        };
        expect(panel).toMatch(new RegExp(`[>．]${register}${afterRegister[ai]}`));
        expect(html).not.toContain('id="mcp-url"');
        expect(panel).not.toMatch(/①でコピーした URL|「Server URL」に①の URL|下の依頼文には①の URL/);
      }
    }
  }
});

test("shows how to issue and copy a key in the Grok Bot and Muse guides", async () => {
  for (const [ai, name, button] of [
    ["grok", "Grok Bot", "Grok Bot 用にコピー（HTTP headers 形式）"],
    ["muse", "Muse", "キー本体のみコピー（Muse / Codex など）"],
  ]) {
    const html = await (await request("/guide?ai=" + ai)).text();
    const panel = html.split(`id="ai-${ai}">`)[1].split(/<div id="ai-|<h3>/)[0];
    expect(panel).toContain(`Karte Personal の「AI 接続キー」を開き，「使う AI」で「${name}」を選んで「AI 接続キーを発行する」を押します．発行直後の画面で「${button}」を押し`);
    if (ai === "grok") expect(panel).toContain("「AI 接続キー（Bearer なし）」欄からキーをコピー");
  }
});

test("serves only local guide screenshots through the same web host checks", async () => {
  const html = await (await request("/guide")).text();
  const paths = [...html.matchAll(/<img src="([^"]+)"/g)].map(match => match[1]).filter(path => path !== "/favicon.svg");
  expect(html).toContain('<img class="brand-mark" src="/favicon.svg" alt="" width="24" height="24">');
  expect(new Set(paths).size).toBe(7);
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
  expect((await browser(cookie).get("/onboarding")).headers.get("Content-Security-Policy")).toContain("img-src 'self'");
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

test("previews the registered URL with a local script, including after validation fails", async () => {
  const reader = browser((await complete({}, personal)).cookie);
  const form = await reader.get("/onboarding");
  assertSecurity(form);
  expect(form.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  const html = await form.text();
  expect(html).toContain("登録した ID はあとから変更できません．");
  expect(html).toMatch(/<input id="handle"[^>]*maxlength="32"/);
  expect(html).toContain(`id="handle-url" data-base="${origin}/@">${origin}/@&lt;id&gt;`);
  expectExternalScripts(html, "/assets/onboarding.js");
  const invalid = await reader.post("/onboarding", { handle: "A<B" });
  expect(invalid.status).toBe(400);
  const error = await invalid.text();
  expect(error).toContain('value="A&lt;B"');
  expectExternalScripts(error, "/assets/onboarding.js");
  const asset = await request("/assets/onboarding.js", undefined, personal);
  expect(asset.status).toBe(200);
  expect(asset.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  assertSecurity(asset);

  const preview = { textContent: origin + "/@<id>", dataset: { base: origin + "/@" } };
  const events = new Map<string, () => void>();
  const input = { value: "A<B", addEventListener: (event: string, handler: () => void) => events.set(event, handler) };
  const document = { getElementById: (id: string) => id === "handle" ? input : preview };
  new Function("document", await asset.text())(document);
  expect(preview.textContent).toBe(origin + "/@a<b");
  input.value = " My-Notes ";
  events.get("input")!();
  expect(preview.textContent).toBe(origin + "/@my-notes");
  input.value = "";
  events.get("input")!();
  expect(preview.textContent).toBe(origin + "/@<id>");
});

test.each([
  ["personal", personal, { hd: undefined }, "/onboarding"],
  ["domain", env, {}, "/"],
  ["email", sharedEmail, { hd: undefined }, "/"],
] as const)("registers a workspace after %s login", async (_kind, config, claims, firstPage) => {
  const { response, cookie } = await complete({ email: email.toUpperCase(), ...claims }, config);
  expectRedirect(response, firstPage);
  const reader = browser(cookie, config);
  const setupGuide = await reader.get("/guide?ai=muse");
  expect(setupGuide.status).toBe(200);
  const setupHtml = await setupGuide.text();
  expect(setupHtml).toContain(setupNotice);
  expect(setupHtml).not.toContain("①に表示される自分の URL を使ってください．");
  expect(setupHtml).toContain('href="/onboarding">ID を登録する');
  expect(setupHtml).toContain("<p>ID を登録すると，自分の URL が入った依頼文が表示されます．</p>");
  expect(setupHtml).not.toContain(origin + "/mcp");
  expect(setupHtml).not.toContain("claude-tools.webp");
  expect(setupHtml).not.toMatch(/(?:id|data-copy)="(?:mcp-url|muse-prompt)"/);
  expectRedirect(await reader.get("/register"), "/onboarding");
  const form = await reader.get("/onboarding");
  expect(form.status).toBe(200);
  const formHtml = await form.text();
  expect(formHtml).toContain("<title>個人 ID を登録 | Karte Personal</title>");
  expect(formHtml).toContain(origin + "/@&lt;id&gt;");
  const invalid = await reader.post("/onboarding", { handle: 'a"<b' });
  expect(invalid.status).toBe(400);
  const invalidHtml = await invalid.text();
  expect(invalidHtml).toContain('value="a&quot;&lt;b"');
  expect(invalidHtml).toContain('<p role="alert" id="handle-error">');
  expect(invalidHtml).toMatch(/<input id="handle"[^>]*aria-describedby="handle-error" aria-invalid="true">/);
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
  expect(html).toContain("<title>Karte Personal</title>");
  expect(html).toContain("新しいノート");
  expect(html).toContain('href="/guide">接続ガイド');
  const guide = await (await reader.get("/guide")).text();
  expect(guide).not.toContain(setupNotice);
  expect(guide).not.toContain("claude-tools.webp");
  expect(guide).toContain('href="/@my-notes">Karte Personal を開く');
  if (firstPage === "/") {
    expect(html).toContain('href="/">Karte Team');
    expect(guide).toContain('href="/">Karte Team を開く</a>');
    expect(await (await reader.get("/")).text()).toContain('href="/@my-notes">Karte Personal');
  } else {
    expect(guide).not.toContain("Karte Team を開く");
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
    "/auth/%6cogout", "/guide/../auth/logout", "/" + "x".repeat(512), "/a/..//evil.test",
    "/@hello?q=" + "資".repeat(100)]) {
    expectRedirect((await complete({}, personal, undefined, false, next)).response, "/onboarding");
  }
  expectRedirect((await complete({}, personal, undefined, false, "/onboarding?q=日本語")).response,
    "/onboarding?q=%E6%97%A5%E6%9C%AC%E8%AA%9E");
  expect((await complete({ email: "unlisted@example.test" }, personal)).response.status).toBe(403);
  const reader = browser((await complete({}, personal)).cookie);
  expectRedirect(await reader.get("/"), "/onboarding");
  expectRedirect(await reader.get("/doc/shared"), "/onboarding");
  expectRedirect(await request("/doc/shared", undefined, personal), "/auth/login?next=%2Fdoc%2Fshared");
  expectRedirect(await reader.get("/doc/missing"), "/onboarding");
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
  const secondDoc = new URL(secondNote.headers.get("Location")!, origin).pathname;
  expect(secondNote.status).toBe(303);

  const fresh = await reader.get("/@first/new");
  expect(fresh.status).toBe(200);
  const editor = await fresh.text();
  expect(editor).toContain('maxlength="200000"');
  expect(editor).toContain('<a class="button secondary" href="/@first">キャンセル</a>');
  expect(editor).toContain('id="body-hint">Markdown（見出し・箇条書き・コードブロックなど）が使えます．</p>');
  expect(editor).toMatch(/<textarea id="body"[^>]*aria-describedby="body-hint"/);
  expectExternalScripts(editor);
  expect((await reader.post("/@first/new", { title: " " })).status).toBe(400);
  expect((await reader.post("/@first/new", { title: "x".repeat(201) })).status).toBe(400);
  const invalidBody = await reader.post("/@first/new", { title: "x", body: "x".repeat(200001) });
  expect(invalidBody.status).toBe(400);
  const bodyError = await invalidBody.text();
  expect(bodyError).toMatch(/<textarea id="body"[^>]*aria-describedby="body-hint note-error" aria-invalid="true"/);
  expect(bodyError).toContain('href="/@first">キャンセル</a>');
  const body = "## Note\n\n<script>secret</script>\n\n[bad](javascript:alert%281%29)\n\nMATCH 100%\n\n| Heading |\n| ---: |\n| Cell |";
  const created = await reader.post("/@first/new", { title: "First <note>", body });
  const doc = new URL(created.headers.get("Location")!, origin).pathname;
  expect(doc).toMatch(new RegExp(`^/@first/doc/${uuid.source}$`));
  expectRedirect(created, doc + "?saved=1", 303);
  const next = doc + "?saved=0&q=one%20two&q=again&flag&?saved=1";
  const saved = await (await reader.get(doc + "?saved=0&saved=1&q=one%20two&%73aved=%31&q=again&flag&?saved=1")).text();
  expect(saved).toContain('<p class="save-notice" role="status">保存しました．</p>');
  const nextField = saved.match(/name="next" value="([^"]*)"/)?.[1].replaceAll("&amp;", "&");
  expect(nextField).toBe(next);
  expectRedirect(await reader.post("/theme", { next: nextField!, theme: "dark" }), next, 303);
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
  expect(html).not.toContain('class="save-notice"');
  for (const item of ["<title>First &lt;note&gt; | Karte Personal</title>", "<h1>First &lt;note&gt;</h1>",
    "<h2>Note</h2>", "&lt;script&gt;secret", "/assets/print.js",
    'id="print" class="button secondary"', `class="button primary" href="${doc}/edit"`,
    `class="button danger" href="${doc}/delete" aria-label="削除（「First &lt;note&gt;」）">削除</a>`]) expect(html).toContain(item);
  expect(html).toContain('<th class="align-right">Heading</th>');
  expect(html).not.toMatch(/<script>|href="javascript:| style=|Second secret|Shared secret/);
  const search = await (await reader.get("/@first?q=match")).text();
  expect(search).toContain('class="workspace list-only"');
  expect(search).toContain('<h1 class="list-heading">Karte Personal</h1>');
  expect(search).toContain("First &lt;note&gt;");
  const matchedNote = await (await reader.get(doc + "?q=match")).text();
  expect(matchedNote).toContain('class="workspace has-detail"');
  expect(matchedNote).not.toContain('class="list-heading"');
  expect(matchedNote).toContain('href="/@first?q=match">ノート一覧へ戻る</a>');
  expect(search).not.toMatch(/Second secret|Shared secret/);
  expect(await (await reader.get("/@first?q=%25")).text()).toContain("First &lt;note&gt;");
  expect(await (await reader.get("/@first?q=_")).text()).not.toContain("First &lt;note&gt;");
  const escapedQuery = await (await reader.get("/@first?q=" + encodeURIComponent('"><script>'))).text();
  expect(escapedQuery).toContain('value="&quot;&gt;&lt;script&gt;"');
  expect(escapedQuery).not.toContain("<script>");
  expectRedirect(await reader.post("/theme", { next: doc + "?q=match", theme: "dark" }), doc + "?q=match", 303);

  const missing = await reader.get("/no-such-page");
  const missingHtml = await missing.text();
  expect(missing.status).toBe(404);
  expect(missingHtml).toContain("<h1>ページが見つかりません</h1>");
  expect(missingHtml).toContain('class="button primary" href="/@first">Karte Personal を開く</a>');
  for (const handle of ["second", "missing", "SECOND", "%73econd", "FIRST", "%66irst"]) {
    const home = "/@" + handle;
    const otherDoc = home + secondDoc.slice("/@second".length);
    for (const path of [home, home + "/new", otherDoc, otherDoc + "/edit", otherDoc + "/delete"]) {
      const denied = await reader.get(path);
      expect(denied.status).toBe(404);
      expect(await denied.text()).toBe(missingHtml);
    }
    for (const path of [home + "/new", otherDoc, otherDoc + "/delete"]) {
      expect((await reader.post(path, { title: "Try" })).status).toBe(404);
    }
  }
  const foreignId = secondDoc.split("/").at(-1)!;
  for (const path of [`/@first/doc/${foreignId}`, `/@first/doc/${foreignId}/edit`, `/@first/doc/${foreignId}/delete`]) {
    const denied = await reader.get(path + "?q=private");
    expect(denied.status).toBe(404);
    expect(await denied.text()).toBe(missingHtml);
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
  const confirm = await reader.get(doc + "/delete");
  expect(confirm.status).toBe(200);
  assertSecurity(confirm);
  const confirmation = await confirm.text();
  expect(confirmation).toContain("<title>ノートを削除 | Karte Personal</title>");
  expect(confirmation).toContain("「First &lt;note&gt;」を削除します．");
  expect(confirmation).toContain(`action="${doc}/delete" method="post">`);
  expect(confirmation).toContain('<button class="button danger">削除する</button>');
  expect(confirmation).toContain(`class="button secondary" href="${doc}">やめる</a>`);
  expectExternalScripts(confirmation);
  expect((await reader.get(doc)).status).toBe(200);

  const edit = await (await reader.get(doc + "/edit")).text();
  expect(edit).toContain('value="First &lt;note&gt;"');
  expect(edit).toContain("&lt;script&gt;secret");
  expect(edit).toContain(`class="button secondary" href="${doc}">キャンセル</a>`);
  expect(edit).toMatch(/<textarea id="body"[^>]*aria-describedby="body-hint"/);
  const invalidEdit = await reader.post(doc, { title: " ", body: "bad" });
  expect(invalidEdit.status).toBe(400);
  const editError = await invalidEdit.text();
  expect(editError).toContain('<p role="alert" id="note-error">');
  expect(editError).toMatch(/<input id="title"[^>]*aria-describedby="note-error" aria-invalid="true">/);
  expect(editError).not.toMatch(/<textarea id="body"[^>]*aria-invalid/);
  expect(editError).toContain(`href="${doc}">キャンセル</a>`);
  expectRedirect(await reader.post(doc, { title: "Revised", body: "NEW body" }), doc + "?saved=1", 303);
  expect(await (await reader.get(doc + "?saved=1")).text()).toContain('<p class="save-notice" role="status">保存しました．</p>');
  expect(await (await reader.get(doc + "/edit?saved=1")).text()).not.toContain('class="save-notice"');
  expect(await (await reader.get("/@first?q=match")).text()).not.toContain("Revised");
  expect(await (await reader.get("/@first?q=new+body")).text()).toContain("Revised");
  expect(await (await reader.get(doc)).text()).toContain("NEW body");
  expectRedirect(await reader.post(doc + "/delete"), "/@first?deleted=1", 303);
  const deleted = await (await reader.get("/@first?deleted=0&deleted=1&q=one%20two&%64eleted=%31&q=again&flag")).text();
  expect(deleted).toContain('<section class="sidebar" aria-labelledby="list-title">\n<p class="save-notice" role="status">ノートを削除しました．</p>');
  const deletedNext = "/@first?deleted=0&q=one%20two&q=again&flag";
  expect(deleted).toContain(`name="next" value="${deletedNext.replaceAll("&", "&amp;")}"`);
  expectRedirect(await reader.post("/theme", { next: deletedNext, theme: "dark" }), deletedNext, 303);
  expect(await (await reader.get(deletedNext)).text()).not.toContain('class="save-notice"');
  const deletedConfirm = await reader.get(doc + "/delete");
  expect(deletedConfirm.status).toBe(404);
  expect(await deletedConfirm.text()).toBe(missingHtml);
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

const connect = "/@my-notes/connect";
const mcpPath = "/@my-notes/mcp";

function revokeNotice(response: Response) {
  const location = response.headers.get("Location")!;
  const notice = new URL(location, origin).searchParams.get("revoked");
  expect(notice).toMatch(new RegExp(`^${uuid.source}$`));
  expectRedirect(response, `${connect}?revoked=${notice}`, 303);
  const name = "__Host-karte_revoked_" + notice;
  return { location, name, flash: getCookie(response, name) };
}

async function registered(config = personal) {
  const { cookie } = await complete({}, config);
  const reader = browser(cookie, config);
  expectRedirect(await reader.post("/onboarding", { handle: "my-notes" }), "/@my-notes", 303);
  return { reader, cookie };
}

test("shows search counts, recent updates and only prefixes attached to UUIDs", async () => {
  const { reader } = await registered();
  const home = "/@my-notes";
  const empty = await (await reader.get(home)).text();
  expect(empty).toContain("まだノートはありません．");
  expect(empty).toContain("ノートを作るか，一覧から開いてください．");
  expect(empty).not.toContain("検索をクリア");
  const entries = [
    ["KT_A-11111111-1111-4111-8111-111111111111", "Prefix note", "2026-01-02T17:05:00Z"],
    ["22222222-2222-4222-8222-222222222222", "Plain note", "2026-01-01T01:00:00Z"],
    ["other-id", "Legacy note", "2026-01-01T02:00:00Z"],
  ];
  await db.DB.batch(entries.map(([id, title, date]) => db.DB.prepare(
    "INSERT INTO personal_docs VALUES ('my-notes', ?1, ?2, '', lower(?2), '', ?3, ?3)",
  ).bind(id, title, date)));
  const recent = await (await reader.get(home)).text();
  expect(recent).toContain('<time datetime="2026-01-02T17:05:00Z">2026/01/03 2:05</time><code>KT_A</code>');
  expect(recent.match(/<code>/g)).toHaveLength(1);
  expect(recent.indexOf("Prefix note")).toBeLessThan(recent.indexOf("Legacy note"));
  expect(recent.indexOf("Legacy note")).toBeLessThan(recent.indexOf("Plain note"));

  for (const q of ["t_a-111", "kt_a-", "_"]) {
    const found = await (await reader.get(home + "?" + new URLSearchParams({ q }))).text();
    expect(found).toContain("検索結果 1 件");
    expect(found).toContain(`href="${home}">検索をクリア</a>`);
    expect(found).toContain("Prefix note");
    expect(found).not.toMatch(/Plain note|Legacy note/);
  }
  const query = '"><script>%';
  const unmatched = await (await reader.get(home + "?" + new URLSearchParams({ q: query }))).text();
  expect(unmatched).toContain("検索結果 0 件");
  expect(unmatched).toContain("「&quot;&gt;&lt;script&gt;%」に一致するノートはありません．");
  expect(unmatched).not.toContain("まだノートはありません．");
  expectExternalScripts(unmatched);
});

async function issuedKey(response: Response) {
  expect(response.status).toBe(200);
  assertSecurity(response);
  expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  expect(response.headers.has("Location")).toBe(false);
  const html = await response.text();
  expect(html).toContain("キー全体を表示するのはこの画面だけ");
  expect(html).toMatch(/<details class="issue-options"><summary>別のキーを発行する<\/summary>[\s\S]*?name="action" value="issue"[\s\S]*?<\/details>/);
  const key = /id="ai-key" rows="2" readonly>(kp_[\w-]{43})<\/textarea>/.exec(html)?.[1];
  expect(key).toBeDefined();
  expect(html.split(key!).length).toBe(2);
  return key!;
}

function selectedApps(html: string) {
  const options = html.match(/<select id="key-app"[^>]*>([\s\S]*?)<\/select>/)?.[1] ?? "";
  return [...options.matchAll(/<option value="([^"]*)" selected\b/g)].map(([, app]) => app);
}

function personalRpc(key: string, method: string, params?: object, path = mcpPath, config: Env = personal) {
  return request(path, {
    method: "POST", headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: method.startsWith("notifications/") ? undefined : 7, method, params }),
  }, config);
}

test("allows Muse to preflight and initialize a personal MCP connection", async () => {
  const { reader } = await registered();
  const key = await issuedKey(await reader.post(connect, { action: "issue" }));
  const preflight = (source: string) => request(mcpPath, {
    method: "OPTIONS", headers: {
      Origin: source, "Access-Control-Request-Method": "POST",
      "Access-Control-Request-Headers": "authorization, content-type, mcp-protocol-version",
    },
  }, personal);
  const initialize = (source: string) => request(mcpPath, {
    method: "POST", headers: { Origin: source, Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" }),
  }, personal);

  const muse = "https://muse.ai";
  const options = await preflight(muse);
  expect(options.status).toBe(204);
  expect(options.headers.get("Access-Control-Allow-Methods")).toBe("POST");
  expect(options.headers.get("Access-Control-Allow-Headers")).toBe("Authorization, Content-Type, MCP-Protocol-Version");
  const post = await initialize(muse);
  expect(post.status).toBe(200);
  expect(await post.json()).toMatchObject({ result: { serverInfo: { name: "karte-personal" } } });
  for (const response of [options, post]) {
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe(muse);
    expect(response.headers.get("Access-Control-Expose-Headers")).toBe("WWW-Authenticate");
    expect(response.headers.get("Vary")).toBe("Origin");
  }

  const unknown = "https://evil.example";
  for (const response of [await preflight(unknown), await initialize(unknown)]) {
    expect(response.status).toBe(403);
    expect(response.headers.has("Access-Control-Allow-Origin")).toBe(false);
  }
});

test("issues private keys, limits concurrent issuance, and frees a slot on revoke", async () => {
  const { reader } = await registered();
  const home = await (await reader.get("/@my-notes")).text();
  expect(home).toContain('href="/@my-notes/connect">AI 接続キー');
  const form = await reader.get(connect);
  assertSecurity(form);
  const formHtml = await form.text();
  expect(formHtml).toContain("<title>AI 接続キー | Karte Personal</title>");
  expect(formHtml).toContain(origin + mcpPath);
  expect(formHtml).toContain('data-copy="personal-url"');
  expect(formHtml).toContain('placeholder="例：Grok Bot / Muse / Codex"');
  expect(formHtml).toContain('<script src="/assets/guide.js" defer></script>');
  expect(formHtml).not.toContain("<details");
  const key = await issuedKey(await reader.post(connect, { action: "issue", label: "<Grok>" }));
  const row = await db.DB.prepare("SELECT * FROM personal_mcp_tokens").first<{ id: string }>();
  expect(row).toMatchObject({
    owner_handle: "my-notes", owner_email: email, label: "<Grok>", token_hash: await sha256(key),
    token_prefix: key.slice(0, 10), last_used_at: null, revoked_at: null,
  });
  expect(JSON.stringify(row)).not.toContain(key);
  const list = await (await reader.get(connect)).text();
  expect(list).not.toContain(key);
  expect(list).not.toContain('id="ai-key"');
  expect(list).toContain("&lt;Grok&gt;");
  expect(list).toContain(key.slice(0, 10));
  expect(list).toContain("日本時間");
  expect(list).toContain("未使用");
  const responses = await Promise.all(Array.from({ length: 6 }, () => reader.post(connect, { action: "issue", ai: "codex" })));
  expect(responses.map(response => response.status).sort()).toEqual([200, 200, 200, 200, 409, 409]);
  for (const response of responses) {
    const html = await response.text();
    if (response.status === 409) {
      expect(html).toContain(`使えるキーは ${keyLimit} 個までです．`);
      expect(selectedApps(html)).toEqual(["codex"]);
      expect(html).not.toContain('id="ai-key"');
      expect(html).not.toContain("<details");
    } else expect(html).toContain("名前なし");
  }
  expect((await reader.post(connect, { action: "revoke", id: row!.id }, "https://foreign.test")).status).toBe(403);
  expect((await personalRpc(key, "ping")).status).toBe(200);
  const used = await db.DB.prepare("SELECT last_used_at FROM personal_mcp_tokens WHERE id = ?")
    .bind(row!.id).first<string>("last_used_at");
  expect(used).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  expect(await (await reader.get(connect)).text()).toContain(`datetime="${used}"`);
  revokeNotice(await reader.post(connect, { action: "revoke", id: row!.id }));
  expect((await personalRpc(key, "ping")).status).toBe(401);
  expect(await issuedKey(await reader.post(connect, { action: "issue", label: "Muse" }))).not.toBe(key);
});

test("confirms a key before revoking it and shows its name once", async () => {
  const { reader, cookie } = await registered();
  const { cookie: secondCookie } = await complete({ email: other }, personal);
  const second = browser(secondCookie);
  expectRedirect(await second.post("/onboarding", { handle: "second" }), "/@second", 303);
  const key = await issuedKey(await reader.post(connect, { action: "issue", label: '"><b>確認</b>' }));
  const id = await db.DB.prepare("SELECT id FROM personal_mcp_tokens").first<string>("id");
  const path = connect + "/revoke/" + id;
  const keys = await (await reader.get(connect)).text();
  expect(keys).toContain(`class="button danger" href="${path}" aria-label="無効にする（「&quot;&gt;&lt;b&gt;確認&lt;/b&gt;」，${key.slice(0, 10)}…）">無効にする</a>`);
  expect(keys).not.toContain('name="action" value="revoke"');

  const confirm = await reader.get(path);
  expect(confirm.status).toBe(200);
  assertSecurity(confirm);
  const html = await confirm.text();
  expect(html).toContain("<title>AI 接続キーを無効にする | Karte Personal</title>");
  expect(html).toContain("「&quot;&gt;&lt;b&gt;確認&lt;/b&gt;」");
  expect(html).toContain(`<code>${key.slice(0, 10)}…</code>`);
  expect(html).not.toContain(key);
  expect(html).toContain(`action="${connect}" method="post">`);
  expect(html).toContain('name="action" value="revoke"');
  expect(html).toContain(`name="id" value="${id}"`);
  expect(html).toContain('<button class="button danger">無効にする</button>');
  expect(html).toContain(`class="button secondary" href="${connect}">やめる</a>`);
  expectExternalScripts(html);

  const missing = await (await reader.get("/missing")).text();
  for (const wrong of [connect + "/revoke/missing", connect + "/revoke/%FF", path.replace("@my-notes", "@second")]) {
    const response = await reader.get(wrong);
    expect(response.status).toBe(404);
    expect(await response.text()).toBe(missing);
  }
  expect((await second.get(path)).status).toBe(404);
  expect((await second.get(path.replace("@my-notes", "@second"))).status).toBe(404);
  expect((await reader.post(connect, { action: "revoke", id: id! }, "https://foreign.test")).status).toBe(403);
  expect((await personalRpc(key, "ping")).status).toBe(200);

  const revoked = await reader.post(connect, { action: "revoke", id: id! });
  const { location, name, flash } = revokeNotice(revoked);
  expect(revoked.headers.getSetCookie()).toEqual([`${name}=${id}; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  const done = await browser(cookie + "; " + flash).get(location);
  const donePage = await done.text();
  expect(donePage).toContain('<p class="save-notice" role="status">「&quot;&gt;&lt;b&gt;確認&lt;/b&gt;」を無効にしました．</p>');
  expect(donePage).not.toContain(path);
  expect(donePage).not.toContain(key);
  expect(done.headers.getSetCookie()).toEqual([`${name}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  expect(await (await reader.get(location)).text()).not.toContain('class="save-notice"');
  const foreignNotice = await browser(secondCookie + "; " + flash).get(location.replace("@my-notes", "@second"));
  expect(await foreignNotice.text()).not.toContain('class="save-notice"');
  expect(foreignNotice.headers.getSetCookie()).toEqual([]);
  expect((await personalRpc(key, "ping")).status).toBe(401);
  const alreadyRevoked = await reader.get(path);
  expect(alreadyRevoked.status).toBe(404);
  expect(await alreadyRevoked.text()).toBe(missing);
  expect((await reader.post(connect, { action: "revoke", id: id! })).status).toBe(404);
});

test("keeps pending revoke notices independent across tabs", async () => {
  const { reader, cookie } = await registered();
  const labels = ["Tab A", "Tab B"];
  const [first, second] = await Promise.all(labels.map(async label => {
    await issuedKey(await reader.post(connect, { action: "issue", label }));
    const id = await db.DB.prepare("SELECT id FROM personal_mcp_tokens WHERE label = ?").bind(label).first<string>("id");
    return revokeNotice(await reader.post(connect, { action: "revoke", id: id! }));
  }));
  expect(first.location).not.toBe(second.location);
  const both = browser([cookie, first.flash, second.flash].join("; "));
  for (const path of [connect, connect + "?revoked=" + crypto.randomUUID(), connect + "?revoked=%22%3E%3Cb%3E"]) {
    const unrelated = await both.get(path);
    expect(unrelated.headers.getSetCookie()).toEqual([]);
    expect(await unrelated.text()).not.toContain('class="save-notice"');
  }

  const firstPage = await both.get(first.location);
  expect(firstPage.headers.getSetCookie()).toEqual([`${first.name}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  const firstHtml = await firstPage.text();
  expect(firstHtml).toContain("「Tab A」を無効にしました．");
  expect(firstHtml).not.toContain("「Tab B」を無効にしました．");

  const remaining = browser(cookie + "; " + second.flash);
  const reloaded = await remaining.get(first.location);
  expect(reloaded.headers.getSetCookie()).toEqual([]);
  expect(await reloaded.text()).not.toContain('class="save-notice"');
  const secondPage = await remaining.get(second.location);
  expect(secondPage.headers.getSetCookie()).toEqual([`${second.name}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  const secondHtml = await secondPage.text();
  expect(secondHtml).toContain("「Tab B」を無効にしました．");
  expect(secondHtml).not.toContain("「Tab A」を無効にしました．");
  expect(await (await reader.get(second.location)).text()).not.toContain('class="save-notice"');
});

test("offers an AI choice and puts the corresponding copy button first", async () => {
  const { reader } = await registered();
  const form = await (await reader.get(connect)).text();
  expect(form).toContain('<label for="key-app">使う AI</label><select id="key-app" name="ai" required>');
  expect(form).toContain('<button class="button primary">AI 接続キーを発行する</button>');
  expect(selectedApps(form)).toEqual([""]);
  for (const [value, name] of [["grok", "Grok Bot"], ["muse", "Muse"], ["codex", "Codex"], ["other", "その他"]]) {
    expect(form).toContain(`<option value="${value}">${name}</option>`);
  }
  const grok = "Grok Bot 用にコピー（HTTP headers 形式）";
  const raw = "キー本体のみコピー（Muse / Codex など）";
  for (const ai of ["grok", "muse", "codex", "other", undefined]) {
    const response = await reader.post(connect, ai === undefined ? { action: "issue" } : { action: "issue", ai });
    await issuedKey(response.clone());
    const html = await response.text();
    const buttons = [...html.matchAll(/<button type="button" class="([^"]+)" data-copy="ai-key"([^>]*) hidden>([^<]+)<\/button>/g)];
    expect(buttons.map(([, style, , label]) => [style, label]), ai).toEqual(ai === "grok" || ai === undefined
      ? [["button primary", grok], ["button secondary", raw]]
      : [["button primary", raw], ["button secondary", grok]]);
    for (const [, , attributes, label] of buttons) {
      expect(attributes.includes(" data-grok")).toBe(label === grok);
      expect(attributes).toContain(label === grok
        ? 'data-copy-status="Bearer 付きの値をコピーしました．"'
        : 'data-copy-status="キー本体をコピーしました（Bearer なし）．"');
    }
    expect(html).toContain('<label for="ai-key">AI 接続キー（Bearer なし）</label>');
  }
});

test("rejects unknown and repeated AI choices without issuing a key", async () => {
  const { cookie } = await registered();
  const headers = { Cookie: cookie, Origin: origin, "Content-Type": "application/x-www-form-urlencoded" };
  for (const choice of ["ai=", "ai=Grok", "ai=grok&ai=muse", "ai=grok&ai=grok", "ai=%3Cbad%3E"]) {
    const response = await request(connect, { method: "POST", headers, body: "action=issue&" + choice }, personal);
    expect(response.status, choice).toBe(400);
    assertSecurity(response);
    const html = await response.text();
    expect(html).toContain('<p role="alert" id="issue-error">使う AI を選び直してください．</p>');
    expect(html).toMatch(/<select id="key-app"[^>]*aria-describedby="issue-error" aria-invalid="true">/);
    expect(html).not.toMatch(/<input id="label"[^>]*aria-invalid/);
    expect(selectedApps(html)).toEqual([""]);
    expect(html).not.toMatch(/AI 接続キーを発行しました|<bad>|&lt;bad&gt;/);
  }
  expect(await db.DB.prepare("SELECT count(*) AS n FROM personal_mcp_tokens").first("n")).toBe(0);
});

test("keeps a valid AI choice when the issue form has other errors", async () => {
  const { cookie } = await registered();
  const headers = { Cookie: cookie, Origin: origin, "Content-Type": "application/x-www-form-urlencoded" };
  const unreadable = "入力を読み取れませんでした．";
  const invalidUtf8 = new Uint8Array([...new TextEncoder().encode("action=issue&ai=muse&label="), 0xff]);
  for (const [body, ai, error] of [
    ["action=issue&ai=muse&label=Mu%00se", "muse", "名前に使えない文字が入っています．"],
    ["action=issue&ai=other&label=" + "a".repeat(81), "other", "名前は80文字までです．"],
    ["action=issue&ai=codex&label=a&label=b", "codex", unreadable],
    ["action=issue&ai=grok&label=%FF", "grok", unreadable],
    [invalidUtf8, "muse", unreadable],
    ["action=issue&ai=muse&%61i=muse&label=%FF", "", unreadable],
  ] as const) {
    const response = await request(connect, { method: "POST", headers, body }, personal);
    expect(response.status, typeof body === "string" ? body : "invalid UTF-8").toBe(400);
    assertSecurity(response);
    const html = await response.text();
    expect(html).toContain(`<p role="alert" id="issue-error">${error}</p>`);
    expect(html).toMatch(/<input id="label"[^>]*aria-describedby="issue-error" aria-invalid="true">/);
    expect(selectedApps(html)).toEqual([ai]);
    expect(html).not.toContain('id="ai-key"');
  }
  expect(await db.DB.prepare("SELECT count(*) AS n FROM personal_mcp_tokens").first("n")).toBe(0);
});

test("protects the connection page and shows personal URLs only to signed-in users with an ID", async () => {
  const { reader, cookie } = await registered();
  const second = browser((await complete({ email: other }, personal)).cookie);
  const unregistered = await second.get(connect);
  expect(unregistered.status).toBe(404);
  expect(await unregistered.text()).toContain('class="button primary" href="/onboarding">個人 ID を登録</a>');
  expect((await second.post(connect, { action: "issue" })).status).toBe(404);
  expectRedirect(await second.post("/onboarding", { handle: "second" }), "/@second", 303);
  expectRedirect(await request(connect, undefined, personal), "/auth/login?next=" + encodeURIComponent(connect));
  expect((await second.get(connect)).status).toBe(404);
  expect((await second.post(connect, { action: "issue" })).status).toBe(404);
  expect((await second.post(connect, { action: "revoke" })).status).toBe(404);
  expect((await reader.post(connect, { action: "issue" }, "https://foreign.test")).status).toBe(403);
  const key = await issuedKey(await reader.post(connect, { action: "issue" }));
  const id = await db.DB.prepare("SELECT id FROM personal_mcp_tokens").first<string>("id");
  expect((await second.post("/@second/connect", { action: "revoke", id: id! })).status).toBe(404);
  expect((await personalRpc(key, "ping")).status).toBe(200);
  for (const ai of ["grok", "muse", "chatgpt", "claude"]) {
    const path = "/guide?ai=" + ai;
    const publicGuide = await (await request(path, undefined, personal)).text();
    expect(publicGuide).not.toContain(origin + "/mcp");
    expect(publicGuide).not.toContain(mcpPath);
    const ownGuide = await (await request(path, { headers: { Cookie: cookie } }, personal)).text();
    expect(ownGuide).toContain(`<textarea id="mcp-url" rows="2" readonly>${origin + mcpPath}</textarea>`);
    expect(ownGuide).toContain('data-copy="mcp-url"');
    expect(ownGuide.match(/<textarea id="muse-prompt"[^>]*>([^<]*)<\/textarea>/)?.[1]).toContain(origin + mcpPath);
    expect(ownGuide).toContain('data-copy="muse-prompt"');
    expect(ownGuide).toContain(`href="${connect}">AI 接続キー</a>`);
    expect(ownGuide).toContain("①に表示される自分の URL を使ってください．");
    expect(ownGuide).not.toMatch(/OAuth|トークン|ハッシュ/i);
    expect(ownGuide).not.toContain(key);
    expect(ownGuide).not.toContain(origin + "/mcp");
    expect(ownGuide).toContain("Google ログインだけで自分のノートにつながります");
  }
});

test("serves personal MCP tools with owner isolation and audit events", async () => {
  const { reader, cookie } = await registered();
  const second = browser((await complete({ email: other }, personal)).cookie);
  expectRedirect(await second.post("/onboarding", { handle: "second" }), "/@second", 303);
  const otherDoc = (await second.post("/@second/new", { title: "Other match" })).headers.get("Location")!;
  const otherId = otherDoc.split("/").at(-1)!;
  await sharedNote("shared-match", "Shared Match");
  const key = await issuedKey(await reader.post(connect, { action: "issue" }));

  for (const method of ["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]) {
    const response = await request(mcpPath, { method }, personal);
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("POST");
    if (method === "HEAD") expect(response.body).toBeNull();
  }
  expect((await request(mcpPath, { method: "POST", headers: { Cookie: cookie } }, personal)).status).toBe(401);
  expect((await personalRpc("invalid", "ping")).status).toBe(401);
  expect((await personalRpc(key, "ping", undefined, "/@second/mcp")).status).toBe(401);
  expect((await personalRpc(key, "ping", undefined, "/@MY-NOTES/mcp")).status).toBe(401);
  expect((await personalRpc(key, "ping", undefined, "/mcp")).status).toBe(401);
  expect((await personalRpc(key, "ping", undefined, mcpPath, { ...personal, PERSONAL_ALLOWED_EMAILS: other })).status).toBe(401);
  expect((await personalRpc(key, "ping", undefined, mcpPath, { ...personal, BETA_HOST: "elsewhere.test" })).status).toBe(404);
  expect((await personalRpc(key, "ping", undefined, mcpPath, env)).status).toBe(200);
  expect((await personalRpc(key, "ping", undefined, mcpPath, sharedEmail)).status).toBe(200);

  const rpc = async (method: string, params?: object) => {
    const response = await personalRpc(key, method, params);
    expect(response.status).toBe(200);
    return response.json<{ jsonrpc: string; id: number; result: {
      protocolVersion?: string; tools?: { name: string }[]; isError?: boolean; content?: { text: string }[];
    }; error?: { code: number } }>();
  };
  const init = await rpc("initialize", { protocolVersion: "2025-06-18" });
  expect(init).toMatchObject({ jsonrpc: "2.0", id: 7, result: { protocolVersion: "2025-06-18", capabilities: { tools: {} } } });
  const notice = await personalRpc(key, "notifications/initialized");
  expect(notice.status).toBe(202);
  expect(notice.body).toBeNull();
  expect((await rpc("ping")).result).toEqual({});
  const { tools } = (await rpc("tools/list")).result;
  expect(tools?.map(tool => tool.name)).toEqual([
    "karte_search", "karte_read", "karte_write_note", "karte_edit",
  ]);
  expect(tools?.find(tool => tool.name === "karte_write_note")).toMatchObject({
    description: expect.stringContaining("prefix-UUID"),
    inputSchema: {
      properties: { prefix: { type: "string", description: expect.stringContaining("空なら省略") } },
      required: ["title", "body"],
    },
  });
  const call = async (name: string, args?: object) => {
    const { result } = await rpc("tools/call", { name, arguments: args });
    return { error: result.isError, ...JSON.parse(result.content![0].text) };
  };
  const created = await call("karte_write_note", { title: " Own match ", body: "first\r\nline" });
  expect(created).toMatchObject({ status: "ok", doc_id: expect.stringMatching(new RegExp(`^${uuid.source}$`)) });
  const id = created.doc_id;
  const results = [{ doc_id: id, title: "Own match" }];
  expect(await call("karte_search")).toMatchObject({ results });
  expect(await call("karte_search", { query: "MATCH" })).toMatchObject({ results });
  expect(await call("karte_search", { query: "x".repeat(500) })).toMatchObject({ results: [] });
  expect(await call("karte_search", { query: "x".repeat(501) })).toMatchObject({ error: true, status: "invalid" });
  expect(await call("karte_read", { id })).toMatchObject({
    document: { doc_id: id, title: "Own match", body: "first\nline" },
  });
  expect(await call("karte_edit", { doc_id: id, title: "Edited", body: "new body" })).toMatchObject({ status: "ok", doc_id: id });
  expect(await call("karte_read", { id, doc_id: otherId })).toMatchObject({ error: true, status: "invalid" });
  expect(await call("karte_edit", { id, doc_id: otherId, title: "Wrong", body: "" }))
    .toMatchObject({ error: true, status: "invalid" });
  expect(await call("karte_read", { id, doc_id: id })).toMatchObject({ document: { title: "Edited", body: "new body" } });
  expect(await (await reader.get("/@my-notes/doc/" + id)).text()).toContain("new body");
  for (const hidden of [otherId, "shared-match"]) {
    expect(await call("karte_read", { doc_id: hidden })).toMatchObject({ error: true, status: "not_found" });
    expect(await call("karte_edit", { id: hidden, title: "attempt", body: "" })).toMatchObject({ error: true, status: "not_found" });
  }
  for (const note of [{ title: " ", body: "" }, { title: "x".repeat(201), body: "" }, { title: "ok", body: "x".repeat(200001) }]) {
    expect(await call("karte_write_note", note)).toMatchObject({ error: true, status: "invalid" });
  }
  expect((await rpc("tools/call", { name: "karte_write_report" })).error?.code).toBe(-32602);
  expect(await db.DB.prepare("SELECT title FROM docs WHERE doc_id = 'shared-match'").first("title")).toBe("Shared Match");
  expect(await (await second.get(otherDoc)).text()).toContain("Other match");
  expect(await db.AUDIT.prepare("SELECT count(*) AS n FROM audit_events WHERE operation = 'search' AND status = 'ok'").first("n")).toBe(3);
  expect(await db.AUDIT.prepare("SELECT count(*) AS n FROM write_audit_events WHERE status = 'ok'").first("n")).toBe(2);
});

test("validates and trims personal MCP note prefixes", async () => {
  const { reader } = await registered();
  const key = await issuedKey(await reader.post(connect, { action: "issue" }));
  const write = async (prefix: unknown) => {
    const response = await personalRpc(key, "tools/call", {
      name: "karte_write_note", arguments: { title: "Prefixed note", body: "", prefix },
    });
    expect(response.status).toBe(200);
    const { result } = await response.json<{ result: { isError?: boolean; content: { text: string }[] } }>();
    return { error: result.isError, ...JSON.parse(result.content[0].text) };
  };
  for (const prefix of [null, 42, true, {}, [], "_KT", "-KT", "K/T", "K\\T", "K.T", "K T", "日本語", "<KT>", "A".repeat(17), "KT\nNEXT", "KT\rNEXT", "KT\u2028NEXT"]) {
    expect(await write(prefix), JSON.stringify(prefix)).toEqual({
      error: true, status: "invalid",
      message: "prefix は文字列で指定してください．先頭は半角英数字です．半角英数字と _ と - が使えます．16文字までです．",
    });
  }
  expect(await db.DB.prepare("SELECT count(*) AS n FROM personal_docs").first("n")).toBe(0);
  for (const [prefix, start] of [["", ""], [" \t\n　", ""], [" \tKt_9--\n", "Kt_9---"], ["9", "9-"], ["A".repeat(16), "A".repeat(16) + "-"]]) {
    expect(await write(prefix), JSON.stringify(prefix)).toMatchObject({
      status: "ok", doc_id: expect.stringMatching(new RegExp(`^${start}${uuid.source}$`)),
    });
  }
});

test("rejects ambiguous forms, control characters and unsupported methods without changing keys", async () => {
  const { cookie, reader } = await registered();
  const headers = { Cookie: cookie, Origin: origin, "Content-Type": "application/x-www-form-urlencoded" };
  for (const method of ["PUT", "DELETE", "HEAD"]) {
    const response = await request(connect, { method, headers }, personal);
    expect(response.status).toBe(405);
    expect(response.headers.get("Allow")).toBe("GET, POST");
    expect(response.body).toBeNull();
    assertSecurity(response);
  }

  const key = await issuedKey(await reader.post(connect, { action: "issue", label: "　Muse  " }));
  const row = await db.DB.prepare("SELECT id, label FROM personal_mcp_tokens").first<{ id: string; label: string }>();
  expect(row?.label).toBe("Muse");
  for (const body of [
    "action=issue&action=revoke", "action=issue&label=a&label=b", "action=issue&label=%09Muse",
    "action=issue&label=Mu%00se", "action=issue&label=Mu%E2%80%AEse",
    "action=issue&label=" + "a".repeat(81), "action=issue&label=%FF",
    "action=revoke&id=" + row!.id + "&id=other",
  ]) {
    const response = await request(connect, { method: "POST", headers, body }, personal);
    expect(response.status, body).toBe(400);
    assertSecurity(response);
    expect(await response.text()).not.toContain(key);
  }
  for (const source of [undefined, "null", "https://foreign.test"]) {
    const denied = new Headers(headers);
    if (source === undefined) denied.delete("Origin");
    else denied.set("Origin", source);
    denied.set("Sec-Fetch-Site", "same-site");
    expect((await request(connect, { method: "POST", headers: denied, body: "action=issue" }, personal)).status).toBe(403);
  }
  expect(await db.DB.prepare("SELECT count(*) AS n FROM personal_mcp_tokens").first("n")).toBe(1);
  expect((await personalRpc(key, "ping")).status).toBe(200);
});

test("requires verified domain membership and rechecks explicit email access", async () => {
  const { cookie } = await complete({ email: email.toUpperCase(), hd: undefined }, personal);
  const reader = browser(cookie);
  expectRedirect(await reader.post("/onboarding", { handle: "my-notes" }), "/@my-notes", 303);
  const key = await issuedKey(await reader.post(connect, { action: "issue" }));
  expect(await db.DB.prepare("SELECT owner_email, hosted FROM personal_mcp_tokens").first())
    .toEqual({ owner_email: email, hosted: 0 });
  expect((await personalRpc(key, "ping", undefined, mcpPath, env)).status).toBe(401);
  expect((await personalRpc(key, "ping", undefined, mcpPath, sharedEmail)).status).toBe(200);
  expect((await personalRpc(key, "ping", undefined, mcpPath, { ...personal, WEB_HOST: "" })).status).toBe(404);
  expect((await personalRpc(key, "ping", undefined, "https://alternate.example.test" + mcpPath)).status).toBe(404);

  const ping = (authorization: string, source = origin) => request(mcpPath, {
    method: "POST", headers: { Authorization: authorization, Origin: source, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  }, personal);
  expect((await ping("bEaReR  " + key)).status).toBe(200);
  expect((await ping("Bearer " + key, "https://foreign.test")).status).toBe(403);
  for (const bad of ["Basic " + key, "Bearer\t" + key, "Bearer " + key + ", Bearer " + key,
    "Bearer " + key.slice(0, -1) + "B"]) {
    const response = await ping(bad);
    expect(response.status).toBe(401);
    expect(response.headers.get("WWW-Authenticate")).toBe("Bearer");
  }

  await db.DB.prepare("UPDATE personal_users SET email = ? WHERE handle = 'my-notes'").bind(other).run();
  expect((await personalRpc(key, "ping")).status).toBe(401);
});

test("keeps the result of a saved note when audit recording fails", async () => {
  const { reader } = await registered();
  const key = await issuedKey(await reader.post(connect, { action: "issue" }));
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const unavailable = { prepare: () => { throw new Error("database unavailable"); } } as unknown as D1Database;
  const response = await personalRpc(key, "tools/call", {
    name: "karte_write_note", arguments: { title: "Saved despite audit failure", body: "" },
  }, mcpPath, { ...personal, AUDIT: unavailable });
  expect(response.status).toBe(200);
  const { result } = await response.json<{ result: { isError?: boolean; content: { text: string }[] } }>();
  expect(result.isError).toBeUndefined();
  expect(JSON.parse(result.content[0].text)).toMatchObject({ status: "ok" });
  expect(await db.DB.prepare("SELECT title FROM personal_docs").first("title")).toBe("Saved despite audit failure");
  expect(log).toHaveBeenCalledWith("Could not record personal MCP audit event");
});

test.each([
  { copy: "ai-key", grok: true, value: "synthetic-key", expected: "Bearer synthetic-key", status: "Bearer 付きの値をコピーしました．" },
  { copy: "ai-key", grok: false, value: "synthetic-key", expected: "synthetic-key", status: "キー本体をコピーしました（Bearer なし）．" },
  { copy: "personal-url", grok: false, value: origin + mcpPath, expected: origin + mcpPath, status: undefined },
])("copies $expected on a page without AI tabs", async ({ copy, grok, value, expected, status: copyStatus }) => {
  const script = await (await request("/assets/guide.js", undefined, personal)).text();
  const writeText = vi.fn(async (_text: string) => {});
  const select = vi.fn();
  const status = { textContent: "" };
  let click: (() => Promise<void>) | undefined;
  const button = {
    hidden: true, dataset: { copy, copyStatus },
    addEventListener: (_type: string, handler: () => Promise<void>) => { click = handler; },
    closest: () => ({ querySelector: () => status }),
    hasAttribute: (name: string) => grok && name === "data-grok",
  };
  const document = {
    querySelector: () => ({ querySelectorAll: (selector: string) => selector === "[data-copy]" ? [button] : [] }),
    getElementById: (id: string) => id === copy ? { value, select } : null,
  };
  const window = { addEventListener: vi.fn() };
  new Function("document", "window", "navigator", script)(document, window, { clipboard: { writeText } });
  expect(window.addEventListener).not.toHaveBeenCalled();
  expect(button.hidden).toBe(false);
  await click!();
  expect(writeText).toHaveBeenCalledExactlyOnceWith(expected);
  expect(status.textContent).toBe(copyStatus ?? "コピーしました．");
  expect(select).not.toHaveBeenCalled();

  writeText.mockRejectedValueOnce(new Error("Clipboard unavailable"));
  await click!();
  expect(status.textContent).toBe(grok
    ? "コピーできませんでした．下のキーをコピーし，先頭に「Bearer」と半角スペースを付けて Grok Bot の「Value」に貼り付けてください．"
    : "選んだ文字をコピーしてください．");
  expect(select).toHaveBeenCalledTimes(grok ? 0 : 1);
});

const openSignup = {
  ...env, PERSONAL_OPEN_SIGNUP: "on", PERSONAL_ALLOWED_EMAILS: "", WEB_ALLOWED_EMAILS: "", WEB_ALLOWED_DOMAINS: "",
};
const guest = { email: "guest@makemirai.com", hd: undefined };

test("lets a verified guest use only their own personal workspace", async () => {
  const { response, cookie } = await complete(guest, openSignup);
  expectRedirect(response, "/onboarding");
  const reader = browser(cookie, openSignup);
  expectRedirect(await reader.post("/onboarding", { handle: "my-notes" }), "/@my-notes", 303);

  const second = browser((await complete({ email: other }, openSignup)).cookie, openSignup);
  expectRedirect(await second.post("/onboarding", { handle: "second" }), "/@second", 303);

  const created = await reader.post("/@my-notes/new", { title: "Guest note", body: "personal body" });
  const doc = created.headers.get("Location")!;
  expectRedirect(created, doc, 303);
  expect(doc).toMatch(/^\/@my-notes\/doc\//);
  expect(await (await reader.get("/@my-notes?q=Guest")).text()).toContain("Guest note");
  expect(await (await reader.get(doc)).text()).toContain("personal body");

  await sharedNote("shared", "Shared secret");
  for (const path of ["/", "/doc/shared"]) expectRedirect(await reader.get(path), "/@my-notes");
  for (const path of ["/@second", "/@second/connect"]) expect((await reader.get(path)).status).toBe(404);

  const key = await issuedKey(await reader.post(connect, { action: "issue" }));
  const call = async (name: string, args: object) => {
    const reply = await personalRpc(key, "tools/call", { name, arguments: args }, mcpPath, openSignup);
    expect(reply.status).toBe(200);
    const { result } = await reply.json<{ result: { isError?: boolean; content: { text: string }[] } }>();
    expect(result.isError).not.toBe(true);
    return JSON.parse(result.content[0].text);
  };
  expect(await call("karte_search", { query: "Guest" })).toMatchObject({ results: [{ title: "Guest note" }] });
  const written = await call("karte_write_note", { title: "MCP note", body: "written by MCP", prefix: "Kt_9--" });
  expect(written).toMatchObject({ status: "ok", doc_id: expect.stringMatching(new RegExp(`^Kt_9---${uuid.source}$`)) });
  const mcpDoc = "/@my-notes/doc/" + written.doc_id;
  const list = await (await reader.get("/@my-notes")).text();
  expect(list).toContain(`href="${mcpDoc}">\n<span class="doc-title">MCP note</span>`);
  expect(list).toContain("<code>Kt_9--</code>");
  const detail = await reader.get(mcpDoc);
  expect(detail.status).toBe(200);
  const html = await detail.text();
  expect(html).toContain("written by MCP");
  expect(html).toContain(`href="${mcpDoc}/edit"`);
  expect(html).toContain(`href="${mcpDoc}/delete"`);
  const edit = await reader.get(mcpDoc + "/edit");
  expect(edit.status).toBe(200);
  expect(await edit.text()).toContain(`action="${mcpDoc}"`);
  expectRedirect(await reader.post(mcpDoc, { title: "Edited note", body: "edited in Web" }), mcpDoc + "?saved=1", 303);
  expect(await (await reader.get(mcpDoc)).text()).toContain("edited in Web");
  expectRedirect(await reader.post(mcpDoc + "/delete"), "/@my-notes?deleted=1", 303);
  expect((await reader.get(mcpDoc)).status).toBe(404);

  for (const path of ["/@second/mcp", "/mcp"]) {
    expect((await personalRpc(key, "ping", undefined, path, openSignup)).status).toBe(401);
  }
});

test("rejects an unverified guest even with open signup", async () => {
  const { response, cookie } = await complete({ ...guest, email_verified: false }, openSignup);
  expect(response.status).toBe(403);
  expect(cookie).toBe("");
});

test.each(["off", undefined, "ON"])("denies unlisted accounts when signup is %s", async (setting) => {
  const closed = { ...openSignup, WEB_ALLOWED_DOMAINS: env.WEB_ALLOWED_DOMAINS, PERSONAL_OPEN_SIGNUP: setting };
  const rejected = await complete(guest, closed);
  expect(rejected.response.status).toBe(403);
  expect(rejected.cookie).toBe("");

  const { cookie } = await complete(guest, openSignup);
  const reader = browser(cookie, openSignup);
  expectRedirect(await reader.post("/onboarding", { handle: "my-notes" }), "/@my-notes", 303);
  const key = await issuedKey(await reader.post(connect, { action: "issue" }));
  expectRedirect(await browser(cookie, closed).get("/@my-notes"), "/auth/login?next=%2F%40my-notes");
  expect((await personalRpc(key, "ping", undefined, mcpPath, closed)).status).toBe(401);
});

test("serves the Karte icon files and links them from every page", async () => {
  const icons = [
    ["/favicon.svg", "image/svg+xml"], ["/favicon.ico", "image/x-icon"],
    ["/favicon-32x32.png", "image/png"], ["/apple-touch-icon.png", "image/png"],
  ] as const;
  for (const [path, type] of icons) {
    const icon = await request(path);
    expect(icon.status, path).toBe(200);
    expect(icon.headers.get("Content-Type"), path).toBe(type);
    expect((await icon.arrayBuffer()).byteLength, path).toBeGreaterThan(100);
    const head = await request(path, { method: "HEAD" });
    expect(head.status, path).toBe(200);
    expect(await head.text()).toBe("");
    expect((await request(path, { method: "POST", headers: { Origin: origin } })).status, path).toBe(405);
    expect((await request(path, undefined, { ...env, WEB_HOST: "" })).status, path).toBe(404);
  }
  const svg = await (await request("/favicon.svg")).text();
  expect(svg).toContain('viewBox="0 0 512 512"');
  expect((await request("/favicon-unknown.png")).status).toBe(404);
  const unknownHead = await request("/favicon-unknown.png", { method: "HEAD", headers: { Accept: "text/html" } });
  expect(unknownHead.status).toBe(404);
  const etag = (await request("/favicon.svg")).headers.get("ETag");
  if (etag) {
    const cached = await request("/favicon.svg", { headers: { "If-None-Match": etag } });
    expect(cached.status).toBe(304);
    expect(await cached.text()).toBe("");
  }
  for (const path of ["/", "/guide"]) {
    const page = await request(path, { headers: { Accept: "text/html" } });
    const html = await page.text();
    expect(html, path).toContain('<link rel="icon" type="image/svg+xml" href="/favicon.svg">');
    expect(html, path).toContain('<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">');
    expect(html, path).toContain('<img class="brand-mark" src="/favicon.svg" alt="" width="24" height="24">');
    expect(page.headers.get("Content-Security-Policy"), path).toContain("img-src 'self'");
  }
});

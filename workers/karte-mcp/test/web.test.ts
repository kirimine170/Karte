import { applyD1Migrations } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { base64url, type JWTPayload } from "jose";
import { expect, test, vi } from "vitest";
import { decode, encode, sha256, type Env } from "../src/shared";
import { loginCookie, mcpCookie, sessionCookie } from "../src/web/auth";
import { themeChoice } from "../src/web/layout";
import { assertSecurity, clientId, db, email, env, getCookie, host, mockGoogle, origin, request, start, complete } from "./web-fixtures";

test("disables all web routes until the settings are present and keeps MCP separate", async () => {
  for (const overrides of [
    { GOOGLE_OAUTH_CLIENT_ID: "" }, { GOOGLE_OAUTH_CLIENT_SECRET: "" },
    { WEB_SESSION_SECRET: "" }, { WEB_HOST: "" }, { WEB_ALLOWED_DOMAINS: " , " },
  ]) {
    for (const path of [
      "/", "/doc/x", "/auth/login", "/auth/callback", "/auth/logout", "/?theme=dark", "/assets/app.css", "/assets/print.js", "/assets/theme.js",
    ]) {
      const hidden = await request(path, undefined, { ...env, ...overrides });
      expect(hidden.status).toBe(404);
      expect(await hidden.text()).toBe("404");
    }
  }
  const token = base64url.encode(crypto.getRandomValues(new Uint8Array(32)));
  const actor = "agent:grok:synthetic";
  await db.DB.prepare("INSERT INTO agent_tokens VALUES (?, ?, ?, NULL, NULL)")
    .bind(actor, await sha256(new Uint8Array(base64url.decode(token))), new Date().toISOString()).run();
  await db.DB.prepare("UPDATE config SET value = ? WHERE key = 'policy'")
    .bind(JSON.stringify({ protocol_version: "1.0", actors: { [actor]: { sensitivity_ceiling: "internal", projects: ["*"] } } })).run();
  const disabled = { ...env, WEB_SESSION_SECRET: "" };
  const ping = (headers: Record<string, string>, config: Env = disabled) => request("/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  }, config);
  expect((await ping({ Cookie: sessionCookie + "=synthetic" })).status).toBe(401);
  expect(await (await ping({ Authorization: "Bearer " + actor + "." + token })).json())
    .toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  expect((await ping({ Authorization: "Bearer " + actor + "." + token }, oauthEnv)).status).toBe(200);
});

test("checks the host before serving web routes and sends visitors to Google through the login route", async () => {
  expect((await request("https://worker.example.test/")).status).toBe(404);
  expect((await request("/", { headers: { Host: "worker.example.test" } })).status).toBe(404);
  expect((await request("http://" + host + "/")).status).toBe(404);
  const publicHome = await request("/?q=synthetic");
  expect(publicHome.status).toBe(200);
  const html = await publicHome.text();
  expect(html).toContain('<div class="landing">');
  expect(html).toContain('href="/auth/login">Google でログインしてはじめる');
  const guide = await (await request("/guide")).text();
  expect(guide).toContain("Google でログインして ID を登録すると，ここに自分の接続先 URL が表示されます．");
  expect(html).not.toContain(origin + "/mcp");
  assertSecurity(publicHome);
  const doc = await request("/doc/x");
  expect(doc.status).toBe(302);
  expect(doc.headers.get("Location")).toBe("/auth/login?next=%2Fdoc%2Fx");
  expect(await doc.text()).toBe("");
  assertSecurity(doc);
  const flow = await start();
  assertSecurity(flow.response);
  expect(flow.google.searchParams.has("prompt")).toBe(false);
  expect(flow.google.origin + flow.google.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
  expect(Object.fromEntries(flow.google.searchParams)).toMatchObject({
    scope: "openid email profile", redirect_uri: origin + "/auth/callback", response_type: "code",
    client_id: clientId, code_challenge_method: "S256",
    state: expect.stringMatching(/^[\w-]{43}$/), nonce: expect.stringMatching(/^[\w-]{43}$/),
    code_challenge: expect.stringMatching(/^[\w-]{43}$/),
  });
  expect(new Set(["state", "nonce", "code_challenge"].map(key => flow.google.searchParams.get(key))).size).toBe(3);
  expect(flow.response.headers.getSetCookie()[0]).toContain("Max-Age=600; Path=/; HttpOnly; Secure; SameSite=Lax");
  const style = await request("/assets/app.css");
  expect(style.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
  assertSecurity(style);
});

test("keeps the shared workspace link while asking a signed-in visitor to register an ID", async () => {
  const { cookie } = await complete();
  const response = await request("/guide", { headers: { Cookie: cookie } });
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('href="/onboarding">ID を登録する');
  expect(html).toContain('href="/">Karte Team を開く');
  expect(html).not.toContain(origin + "/mcp");
});

test("rejects a different state before calling Google", async () => {
  const { response, cookie } = await complete({}, env, "different");
  expect(response.status).toBe(403);
  expect(cookie).toBe("");
  assertSecurity(response);
});

test.each([
  ["nonce", { nonce: "different" }],
  ["audience", { aud: "different" }],
  ["issuer", { iss: "https://other.example.test" }],
  ["expiry", { exp: 1 }],
  ["unverified email", { email_verified: false }],
  ["email outside the allowlist", { email: "reader@other.example.test", hd: "other.example.test" }],
  ["missing hosted domain", { hd: undefined }],
  ["different hosted domain", { hd: "other.example.test" }],
  ["different email domain", { email: "reader@other.example.test" }],
] as const)("rejects an ID token with %s", async (_label, claims) => {
  const result = await complete(claims);
  expect(result.response.status).toBe(403);
  expect(result.cookie).toBe("");
});

test("verifies Google's signature", async () => {
  expect((await complete({}, env, undefined, true)).response.status).toBe(403);
});

test("signs an eight hour session and checks expiry, integrity, permission and logout", async () => {
  const { response, cookie } = await complete({ iss: "accounts.google.com", email: email.toUpperCase() });
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe("/");
  expect(response.headers.getSetCookie().find(value => value.startsWith(cookie + ";")))
    .toContain("Max-Age=28800; Path=/; HttpOnly; Secure; SameSite=Lax");
  expect(response.headers.getSetCookie()).toContainEqual(expect.stringContaining(loginCookie + "=; Max-Age=0"));
  const payload = cookie.slice(sessionCookie.length + 1).split(".")[0];
  const claims = JSON.parse(new TextDecoder().decode(base64url.decode(payload)));
  expect(claims).toEqual({ email, exp: expect.any(Number) });
  const headers = { Cookie: cookie };
  expect((await request("/", { headers })).status).toBe(200);
  expect((await request("/doc/x", { headers: { Cookie: cookie + "x" } })).headers.get("Location")).toBe("/auth/login?next=%2Fdoc%2Fx");
  expect((await request("/doc/x", { headers }, { ...env, WEB_ALLOWED_DOMAINS: "other.example.test" })).status).toBe(302);
  expect((await request("/", { headers }, { ...env, BETA_HOST: host, WEB_ALLOWED_DOMAINS: "" })).status).toBe(404);
  expect((await request("/auth/logout", { headers })).status).toBe(405);
  expect((await request("/auth/logout", { method: "POST", headers: { ...headers, Origin: "https://other.example.test" } })).status).toBe(403);
  const logout = await request("/auth/logout", { method: "POST", headers: { ...headers, Origin: origin } });
  expect(logout.status).toBe(200);
  expect(logout.headers.getSetCookie()).toContainEqual(expect.stringContaining(sessionCookie + "=; Max-Age=0"));
  vi.spyOn(Date, "now").mockReturnValue(claims.exp * 1000);
  expect((await request("/doc/x", { headers })).headers.get("Location")).toBe("/auth/login?next=%2Fdoc%2Fx");
});

test("accepts explicitly allowed addresses without granting domain access", async () => {
  const config = { ...env, WEB_ALLOWED_EMAILS: " READER@EXAMPLE.TEST ", WEB_ALLOWED_DOMAINS: "" };
  const { response, cookie } = await complete({ hd: undefined }, config);
  expect(response.status).toBe(302);
  expect((await request("/", { headers: { Cookie: cookie } }, config)).status).toBe(200);
  expect((await request("/doc/x", { headers: { Cookie: cookie } })).headers.get("Location")).toBe("/auth/login?next=%2Fdoc%2Fx");
});

test("reuses the index and audit, hides sensitive documents and renders safe Markdown", async () => {
  const body = "synthetic\n\n## Heading\n\n<script>alert(1)</script>\n\n" +
    "[bad](javascript:alert%281%29) [relative](./next) [external](https://example.test/) [mail](mailto:reader@example.test)\n\n![image](https://example.test/image.png)";
  for (const [id, level] of [
    ["public", "public"], ["internal", "internal"], ["confidential", "confidential"], ["restricted", "restricted"],
    ["..", "public"],
  ]) {
    await db.DB.batch([
      db.DB.prepare(`INSERT INTO docs (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at,
        sha256, md5, size, body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
        VALUES (?1, 'content/note.md', ?1, ?2, 'example', 'note', ?4, '[]', '2026-01-02', 'hash', 'md5', 100, ?3,
        ?2, '[]', '[]', 'example', 'note', '2026-01-02', 0)`).bind(id, "synthetic-" + id, body, level),
      db.DB.prepare("INSERT INTO search_bodies VALUES (?, ?)").bind(id, body.toLowerCase()),
    ]);
  }
  const { cookie } = await complete();
  const headers = { Cookie: cookie };
  await db.DB.prepare("UPDATE docs SET updated_at = '2026-01-03' WHERE doc_id = 'public'").run();
  const recent = await request("/", { headers });
  expect(recent.status).toBe(200);
  assertSecurity(recent);
  const home = await recent.text();
  expect(home).toContain("<title>Karte Team</title>");
  expect(home).toContain('<h1 class="list-heading">Karte Team</h1>');
  expect(home).toContain("最近の文書");
  expect(home).toContain('href="/doc/public"');
  expect(home).toContain('href="/doc/internal"');
  expect(home.indexOf('href="/doc/public"')).toBeLessThan(home.indexOf('href="/doc/?id=.."'));
  expect(home).toContain("content/note.md");
  expect(home).not.toMatch(/confidential|restricted|Heading/);
  const result = await request("/?q=synthetic", { headers });
  expect(result.status).toBe(200);
  assertSecurity(result);
  const html = await result.text();
  for (const level of ["public", "internal"]) {
    expect(html).toContain(`href="/doc/${level}?q=synthetic"`);
  }
  for (const level of ["confidential", "restricted"]) {
    expect(html).not.toContain(level);
    expect((await request("/doc/" + level, { headers })).status).toBe(404);
  }
  expect(html).toContain('href="/doc/?id=..&amp;q=synthetic"');
  expect(html).toContain('class="workspace list-only"');
  const dot = await request("/doc/?id=..", { headers });
  expect(dot.status).toBe(200);
  expect(await dot.text()).toContain("<h1>synthetic-..</h1>");
  await db.DB.prepare("UPDATE docs SET updated_at = '2026-01-02T17:05:00Z' WHERE doc_id = 'internal'").run();
  const doc = await request("/doc/internal?q=synthetic", { headers });
  expect(doc.status).toBe(200);
  assertSecurity(doc);
  const article = await doc.text();
  const printButton = '<button id="print" class="button secondary" type="button">印刷</button>';
  expect(article).toContain(printButton);
  expect(article).toContain('<script src="/assets/print.js" defer></script>');
  expect(article).not.toMatch(/\sonclick=/i);
  expect(doc.headers.get("Content-Security-Policy")?.split("; ")).toContain("script-src 'self'");
  const missing = await request("/doc/missing", { headers });
  expect(missing.status).toBe(404);
  const missingHtml = await missing.text();
  expect(missingHtml).toBe(await (await request("/missing", { headers })).text());
  for (const [response, page] of [[recent, home], [result, html], [missing, missingHtml]] as const) {
    expect(page).not.toContain(printButton);
    expect(page).not.toContain("/assets/print.js");
    expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  }
  expect(article).toContain('href="/doc/internal?q=synthetic" aria-current="page"');
  expect(article).toContain("<title>synthetic-internal | Karte Team</title>");
  expect(article).toContain('class="workspace has-detail"');
  expect(article).not.toContain('class="list-heading"');
  expect(article).toContain('href="/?q=synthetic">文書一覧へ戻る</a>');
  expect(article).toContain("<dt>更新日（日本時間）</dt>");
  expect(article).toContain('value="synthetic"');
  expect(article).toContain("<dt>種類</dt><dd>メモ</dd>");
  expect(article).toContain("<dt>公開範囲</dt><dd>内部向け</dd>");
  expect(article).toContain('<time datetime="2026-01-02T17:05:00Z">2026/01/03 2:05</time>');
  expect(article).toContain("<h2>Heading</h2>");
  expect(article).toContain("&lt;script&gt;");
  expect(article).not.toContain("<script>");
  expect(article.replace(/<img class="brand-mark"[^>]*>/, "")).not.toContain("<img");
  expect(article).not.toContain('href="javascript:');
  expect(article).not.toContain('href="mailto:');
  expect(article).toContain('href="./next"');
  expect(article).toContain('href="https://example.test/"');
  for (const page of [home, html, article]) {
    for (const marker of ['class="topbar"', 'role="search"', 'class="documents"', 'class="preview"']) {
      expect(page).toContain(marker);
    }
  }
  const audit = await db.AUDIT.prepare("SELECT actor_id, operation, status, result_count FROM audit_events ORDER BY operation, result_count").all();
  expect(audit.results).toEqual([
    { actor_id: "web:" + email, operation: "read", status: "denied", result_count: 0 },
    { actor_id: "web:" + email, operation: "read", status: "denied", result_count: 0 },
    { actor_id: "web:" + email, operation: "read", status: "denied", result_count: 0 },
    { actor_id: "web:" + email, operation: "read", status: "ok", result_count: 1 },
    { actor_id: "web:" + email, operation: "read", status: "ok", result_count: 1 },
    { actor_id: "web:" + email, operation: "search", status: "ok", result_count: 3 },
    { actor_id: "web:" + email, operation: "search", status: "ok", result_count: 3 },
  ]);

  const target = "/doc/?id=..&q=synthetic%20query";
  const visitor = await request(target);
  expect(visitor.status).toBe(302);
  const next = new URL(visitor.headers.get("Location")!, origin).searchParams.get("next");
  expect(next).toBe(target);
  const login = await complete({}, env, undefined, false, next!);
  expect(login.response.headers.get("Location")).toBe(target);
  const returned = await request(target, { headers: { Cookie: login.cookie } });
  expect(returned.status).toBe(200);
  expect(await returned.text()).toContain("<h1>synthetic-..</h1>");
  for (const path of ["/doc/%2F%2Fother.example.test", "/doc/internal?q=%0a", "/doc/internal?q=" + "x".repeat(512)]) {
    const unsafe = await request(path);
    expect(unsafe.headers.get("Location")).toBe("/auth/login");
  }
  expect(await (await request("/doc/restricted", { headers })).text()).toBe(missingHtml);
});

test("returns to shared documents with a slash in the ID or a long search after login", async () => {
  for (const [id, sensitivity] of [["notes/daily", "internal"], ["notes/private", "restricted"]]) {
    await db.DB.prepare(`INSERT INTO docs
      (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256, md5, size, body,
       title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
      VALUES (?1, 'content/note.md', ?1, ?1, 'example', 'note', ?2, '[]', '2026-01-02', '', '', 0, '',
       ?1, '[]', '[]', 'example', 'note', '2026-01-02', 0)`).bind(id, sensitivity).run();
  }
  const doc = "/doc/notes%2Fdaily";
  const query = "資料".repeat(248) + " a&/";
  const long = doc + "?" + new URLSearchParams({ q: query, flag: "one two" });
  expect(query).toHaveLength(500);
  expect(long.length).toBeGreaterThan(4096);

  async function visit(target: string, config = env) {
    const visitor = await request(target, undefined, config);
    expect(visitor.status).toBe(302);
    const loginPath = visitor.headers.get("Location")!;
    expect(new URL(loginPath, origin).searchParams.get("next")).toBe(target);
    const login = await request(loginPath, undefined, config);
    const google = new URL(login.headers.get("Location")!);
    const setCookie = login.headers.getSetCookie()[0];
    expect(setCookie).toContain("Path=/; HttpOnly; Secure; SameSite=Lax");
    expect(encode(setCookie).length).toBeLessThanOrEqual(4096);
    await mockGoogle(google);
    const callback = "/auth/callback?" + new URLSearchParams({
      code: "synthetic-code", state: google.searchParams.get("state")!,
    });
    const signed = await request(callback, { headers: { Cookie: getCookie(login, loginCookie) } }, config);
    expect(signed.status).toBe(302);
    expect(signed.headers.get("Location")).toBe(target);
    const headers = { Cookie: getCookie(signed, sessionCookie) };
    return request(target, { headers }, config);
  }

  const short = await visit(doc);
  expect(short.status).toBe(200);
  expect(await short.text()).toContain("<h1>notes/daily</h1>");
  const returned = await visit(long);
  expect(returned.status).toBe(200);
  const html = await returned.text();
  expect(html).toContain("<h1>notes/daily</h1>");
  expect(html).toContain('value="' + query.replace("&", "&amp;") + '"');
  expect(html).toContain('href="/?' + new URLSearchParams({ q: query }) + '">文書一覧へ戻る</a>');

  const restricted = await visit("/doc/notes%2Fprivate");
  const missing = await visit("/doc/notes%2Fmissing");
  expect(restricted.status).toBe(404);
  expect(missing.status).toBe(404);
  expect(await restricted.text()).toBe(await missing.text());
  const personalOnly = { ...env, WEB_ALLOWED_DOMAINS: "", PERSONAL_ALLOWED_EMAILS: email };
  const denied = await visit(doc, personalOnly);
  expect(denied.status).toBe(302);
  expect(denied.headers.get("Location")).toBe("/onboarding");
});

test("rejects unsafe document return paths at both login entry points", async () => {
  for (const path of [
    "/doc/%2Fother.example.test", "/doc/notes%2F%2Fdaily", "/doc/notes%252Fdaily",
    "/doc/notes/daily%2Fextra", "/doc/notes%2F..%2Fdaily", "/doc/notes%2F%252e%252e%2Fdaily",
    "/doc/notes%2Fdaily%5Cextra", "/doc/notes%2Fdaily%255cextra", "/doc/notes%2Fdaily%250a",
    "/doc/notes%2Fdaily?q=%C2%85", "/doc/notes%2Fdaily?q=" + "資".repeat(501),
    "/doc/notes%2Fdaily?q=valid&other=" + "x".repeat(3000),
  ]) {
    expect((await request(path)).headers.get("Location"), path).toBe("/auth/login");
    const { response } = await complete({}, env, undefined, false, path);
    expect(response.headers.get("Location"), path).toBe("/");
  }
});

test("shows shared search counts and explains when results reach the display limits", async () => {
  const { cookie } = await complete();
  const browse = async (path: string) => {
    const response = await request(path, { headers: { Cookie: cookie } });
    expect(response.status).toBe(200);
    return response.text();
  };
  const empty = await browse("/");
  expect(empty).toContain("まだ文書はありません．");
  expect(empty).toContain("一覧から文書を選ぶか，検索してください．");
  expect(empty).not.toMatch(/検索をクリア|上位 .* 件を表示しています/);
  const unmatched = await browse("/?" + new URLSearchParams({ q: '"><script>' }));
  expect(unmatched).toContain("検索結果 0 件");
  expect(unmatched).toContain('href="/">検索をクリア</a>');
  expect(unmatched).toContain("「&quot;&gt;&lt;script&gt;」に一致する文書はありません．");
  expect(unmatched).not.toContain("まだ文書はありません．");
  expect(unmatched).not.toContain("<script>");

  const seed = async (start: number, end: number) => {
    await db.DB.batch([
      db.DB.prepare(`WITH RECURSIVE numbers(n) AS (SELECT ?1 UNION ALL SELECT n + 1 FROM numbers WHERE n < ?2)
        INSERT INTO docs (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at,
          sha256, md5, size, body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
        SELECT printf('id%02d', n), 'content/list.md', printf('id%02d', n),
          CASE WHEN n = 1 THEN 'Unique' WHEN n <= 21 THEN 'Needle' ELSE 'Other' END,
          'example', 'note', 'public', '[]', '2026-01-01', '', '', 0, '',
          CASE WHEN n = 1 THEN 'unique' WHEN n <= 21 THEN 'needle' ELSE 'other' END,
          '[]', '[]', 'example', 'note', '2026-01-01', 0
        FROM numbers`).bind(start, end),
      db.DB.prepare("INSERT OR IGNORE INTO search_bodies SELECT drive_file_id, '' FROM docs"),
    ]);
  };
  await seed(1, 49);
  expect(await browse("/")).not.toContain("上位 50 件を表示しています．");
  const one = await browse("/?q=Unique");
  expect(one).toContain("検索結果 1 件");
  expect(one).not.toContain("上位 20 件を表示しています．");
  const search = await browse("/?q=Needle");
  expect(search).toContain("検索結果 20 件");
  expect(search).toContain("上位 20 件を表示しています．");
  expect(search.match(/href="\/doc\/id\d+\?q=Needle"/g)).toHaveLength(20);
  await seed(50, 51);
  const recent = await browse("/");
  expect(recent).toContain("上位 50 件を表示しています．");
  expect(recent.match(/href="\/doc\/id\d+"/g)).toHaveLength(50);
});

test("serves the print styles and button script from the same origin", async () => {
  const styles = await request("/assets/app.css");
  expect(styles.status).toBe(200);
  expect(styles.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
  const css = await styles.text();
  expect(css).toMatch(/@media print\s*\{/);
  expect(css).toContain("break-after: avoid-page");
  expect(css).toMatch(/tr\s*\{\s*break-inside: avoid-page/);

  const script = await request("/assets/print.js");
  expect(script.status).toBe(200);
  expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  assertSecurity(script);
  expect(await script.text()).toContain('addEventListener("click", () => window.print())');
});


test("defaults to the system theme and honors explicit choices with a form fallback", async () => {
  const { cookie } = await complete();
  for (const [preference, expected] of [
    ["", "system"], ["; karte_theme=light", "light"], ["; karte_theme=dark", "dark"],
    ["; karte_theme=hc", "hc"], ['; karte_theme=bad"value', "system"],
    ["; karte_theme=dark; karte_theme_choice=system", "system"],
  ]) {
    const response = await request("/", { headers: { Cookie: cookie + preference } });
    assertSecurity(response);
    const html = await response.text();
    expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(html).toContain(expected === "system" ? '<html lang="ja">' : `data-theme="${expected}"`);
    const labels = { system: "端末の設定", light: "明るい", dark: "暗い", hc: "コントラスト強" };
    for (const [value, label] of Object.entries(labels)) {
      expect(html).toContain(`<option value="${value}"${value === expected ? " selected" : ""}>${label}</option>`);
    }
    expect(html).toContain('<script src="/assets/theme.js" defer></script>');
    expect(html).toContain('<noscript><button class="button secondary">適用</button></noscript>');
    expect(html).not.toMatch(/<script>|\sonchange=/i);
    const csp = response.headers.get("Content-Security-Policy")?.split("; ");
    expect(csp).toContain("script-src 'self'");
    expect(csp).toContain("connect-src 'self'");
  }

  const script = await request("/assets/theme.js");
  expect(script.status).toBe(200);
  expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  assertSecurity(script);
  expect(await script.text()).toContain('addEventListener("change"');
  const css = await (await request("/assets/app.css")).text();
  expect(css).toMatch(/@media screen and \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme\]\) \{\s*color-scheme: dark/);
  expect(css).toMatch(/@media print \{\s*:root, :root\[data-theme\] \{\s*color-scheme: light/);

  const unchanged = await request("/doc/?id=..&q=synthetic&theme=hc", { headers: { Cookie: cookie } });
  expect(unchanged.headers.getSetCookie()).toEqual([]);
  const form = () => new URLSearchParams({ next: "/doc/?id=..&q=synthetic", theme: "hc" });
  const blocked = await request("/theme", { method: "POST", body: form() });
  expect(blocked.status).toBe(403);
  assertSecurity(blocked);
  const changed = await request("/theme", { method: "POST", headers: { Origin: origin }, body: form() });
  expect(changed.status).toBe(303);
  assertSecurity(changed);
  expect(changed.headers.get("Location")).toBe("/doc/?id=..&q=synthetic");
  expect(changed.headers.getSetCookie()).toEqual([
    "karte_theme=hc; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Lax",
  ]);
  const system = await request("/theme", {
    method: "POST", headers: { Origin: origin, Cookie: "karte_theme=dark" },
    body: new URLSearchParams({ next: "/guide", theme: "system" }),
  });
  expect(system.headers.getSetCookie()[0]).toContain("karte_theme=system;");
  for (const source of [origin, "https://other.example.test"]) {
    const saved = await request("/theme", {
      method: "POST", headers: { Origin: source, Accept: "application/json" }, body: form(),
    });
    assertSecurity(saved);
    expect(saved.status).toBe(source === origin ? 204 : 403);
    expect(saved.headers.has("Location")).toBe(false);
    expect(saved.headers.getSetCookie()).toEqual(source === origin ? changed.headers.getSetCookie() : []);
    expect(await saved.text()).toBe("");
  }

  const headers = { Cookie: cookie + "; karte_theme=hc", Origin: origin };
  const logout = await request("/auth/logout", { method: "POST", headers });
  const failed = await request("/auth/callback", { headers: { Cookie: "karte_theme=dark" } });
  const unavailable = await request("/", { headers }, { ...env, DB: {} as D1Database });
  expect(unavailable.status).toBe(500);
  const errorHtml = await unavailable.text();
  expect(errorHtml).toContain('data-theme="hc"');
  expect(errorHtml).toContain('href="/">Karte Team</a>');
  expect(errorHtml).toContain('action="/auth/logout"');
  expect(failed.status).toBe(403);
  for (const [response, theme] of [[failed, "dark"], [logout, "hc"]] as const) {
    const html = await response.text();
    expect(html).toContain(`data-theme="${theme}"`);
    expect(html).toContain('href="/guide">接続ガイド</a>');
    expect(html).toContain('href="/auth/login">ログイン</a>');
    expect(html).toContain('<script src="/assets/theme.js" defer></script>');
    expect(html).not.toContain('action="/auth/logout"');
  }
  expect(logout.headers.getSetCookie().every(value => !value.startsWith("karte_theme="))).toBe(true);
});

test("saves the latest theme before navigation even when the responses arrive out of order", async () => {
  const script = await (await request("/assets/theme.js")).text();
  const calls: { finish: () => Promise<Response> }[] = [];
  const status = { textContent: "" };
  const document = {
    cookie: "",
    documentElement: { dataset: { theme: "light" } },
    getElementById: (id: string) => id === "theme" ? select : status,
  };
  const form = { action: "/theme", addEventListener: vi.fn() };
  let change!: () => Promise<void>;
  const select = {
    value: "light", form,
    addEventListener: (_type: string, listener: () => Promise<void>) => { change = listener; },
  };
  const themeHeader = () => `${document.cookie.split(";", 1)[0]}; karte_theme=light`;
  const fetch = (path: string, init: RequestInit) => {
    expect(init.keepalive).toBe(true);
    const headers = new Headers(init.headers);
    headers.set("Cookie", themeHeader());
    headers.set("Origin", origin);
    const response = request(path, { ...init, headers });
    return new Promise<Response>(resolve => calls.push({ finish: async () => {
      const result = await response;
      resolve(result);
      return result;
    } }));
  };
  new Function("document", "fetch", script)(document, fetch);

  select.value = "dark";
  const first = change();
  select.value = "hc";
  const second = change();
  expect(calls).toHaveLength(2);
  expect(document.documentElement.dataset.theme).toBe("hc");
  expect(document.cookie).toBe(`${themeChoice}=hc; Max-Age=31536000; Path=/; Secure; SameSite=Lax`);
  const visit = async () => expect(await (await request("/guide", { headers: { Cookie: themeHeader() } })).text())
    .toContain('data-theme="hc"');
  await visit();

  for (const call of [calls[1], calls[0]]) {
    const result = await call.finish();
    expect(result.status).toBe(204);
    expect(result.headers.getSetCookie()).toEqual([]);
    await visit();
  }
  await Promise.all([first, second]);
  expect(status.textContent).toBe("");
});

test("confirms browser theme changes and lets the form replace a prior choice", async () => {
  for (const [source, choice, status] of [[origin, "dark", 204], [origin, "hc", 409], ["https://other.test", "dark", 403]] as const) {
    const result = await request("/theme", {
      method: "POST", headers: { Origin: source, Cookie: `${themeChoice}=${choice}`, Accept: "application/json" },
      body: new URLSearchParams({ theme: "dark", source: "browser" }),
    });
    expect(result.status).toBe(status);
    expect(result.headers.getSetCookie()).toEqual([]);
  }
  const result = await request("/theme", {
    method: "POST", headers: { Origin: origin, Cookie: `${themeChoice}=dark` },
    body: new URLSearchParams({ theme: "hc", next: "/guide" }),
  });
  expect(result.status).toBe(303);
  expect(result.headers.get("Location")).toBe("/guide");
  expect(result.headers.getSetCookie()).toEqual([
    "karte_theme=hc; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Lax",
    `${themeChoice}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`,
  ]);
  const page = await request("/guide", { headers: { Cookie: `karte_theme=hc; ${themeChoice}=invalid` } });
  expect(await page.text()).toContain('data-theme="hc"');
});

test("keeps API responses separate from the generic browser 404", async () => {
  const headers = { Accept: "text/html" };
  for (const path of ["/oauth/missing", "/.well-known/missing", "/api/missing", "/mcp/missing", "/healthz", "/missing"]) {
    const accept = path === "/missing" ? { Accept: "application/json" } : headers;
    const result = await request(path, { headers: accept });
    expect(result.status).toBe(404);
    expect(await result.text()).toBe("404 page not found\n");
  }
  expect((await request("/mcp", { headers })).status).toBe(405);
  expect((await request("/@missing/mcp", { headers })).status).toBe(405);
});

test("keeps the plain response for the assets path without a trailing slash", async () => {
  const result = await request("/assets", { headers: { Accept: "text/html" } });
  expect(result.status).toBe(404);
  expect(result.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(result.headers.get("Cache-Control")).toBe("no-store");
  expect(await result.text()).toBe("404 page not found\n");
});

test("hides indexed inbox messages from the web list, search and read", async () => {
  const sender = "agent:grok:sender";
  await db.DB.batch([
    db.DB.prepare(`INSERT INTO docs (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at,
      sha256, md5, size, body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation,
      sender_id) VALUES ('message', 'content/INBOX/item/message.md', 'private-message', 'Inbox fixture', 'inbox',
      'message', 'internal', '[]', '2026-01-02', 'hash', 'md5', 16, 'Synthetic secret', 'inbox fixture', '[]', '[]',
      'inbox', 'message', '2026-01-02', 0, ?)`).bind(sender),
    db.DB.prepare("INSERT INTO search_bodies VALUES ('message', 'synthetic secret')"),
  ]);
  const { cookie } = await complete();
  const headers = { Cookie: cookie };
  for (const url of ["/", "/?q=synthetic"]) {
    const response = await request(url, { headers });
    expect(response.status).toBe(200);
    expect(await response.text()).not.toMatch(/private-message|Inbox fixture|Synthetic secret/);
  }
  expect((await request("/doc/private-message", { headers })).status)
    .toBe((await request("/doc/missing-message", { headers })).status);
});

const oauthEnv = {
  ...env, MCP_OAUTH: "on", MCP_OAUTH_ALLOWED_EMAILS: email, WEB_ALLOWED_DOMAINS: "",
};
const resource = origin + "/mcp";
const metadata = "/.well-known/oauth-protected-resource";
const serverMetadata = "/.well-known/oauth-authorization-server";
const oauthRoutes = [
  [metadata, "GET"], [metadata + "/mcp", "GET"], [serverMetadata, "GET"],
  ["/oauth/authorize", "GET"], ["/oauth/authorize/start", "POST"], ["/oauth/authorize/cancel", "POST"],
  ["/oauth/token", "POST"], ["/oauth/register", "POST"],
];
const redirectUri = "https://chatgpt.com/connector_platform_oauth_redirect";
const callbackUri = "https://chatgpt.com/connector/oauth/synthetic-id";
const claudeUri = "https://claude.ai/api/mcp/auth_callback";
const grokUri = "http://localhost:8787/callback";
const geminiUri = "https://oauth-redirect.googleusercontent.com/r/user_bound_custom-mcp-synthetic";
const verifier = "a".repeat(43);
const clientState = "synthetic+state";

function oauthRequest(path: string, init?: RequestInit, config: Env = oauthEnv) {
  return request(path, init, config);
}

function registerClient(redirects = [redirectUri, callbackUri], extra = {}) {
  return oauthRequest("/oauth/register", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ redirect_uris: redirects, client_name: "Synthetic client", ...extra }),
  });
}

async function authParams(uri = redirectUri, redirects?: string[]) {
  const registered = await registerClient(redirects);
  expect(registered.status).toBe(201);
  const { client_id, client_name } = await registered.json<{ client_id: string; client_name: string }>();
  expect(client_name).toBe(uri === claudeUri ? "Claude" : uri === grokUri ? "Grok Bot" : "Synthetic client");
  const challenge = base64url.encode(new Uint8Array(await crypto.subtle.digest("SHA-256", encode(verifier))));
  return {
    client_id, redirect_uri: uri, response_type: "code", resource, state: clientState,
    code_challenge: challenge, code_challenge_method: "S256", scope: "karte.read",
  };
}

function authorize(params: Record<string, string>, config = oauthEnv) {
  return oauthRequest("/oauth/authorize?" + new URLSearchParams(params), undefined, config);
}

const startPath = "/oauth/authorize/start";
const cancelPath = "/oauth/authorize/cancel";

async function confirmation(params: Record<string, string>, config = oauthEnv) {
  const response = await authorize(params, config);
  expect(response.status).toBe(200);
  expect(response.headers.get("Location")).toBeNull();
  expect(response.headers.getSetCookie()[0]).toContain("Max-Age=300; Path=/; HttpOnly; Secure; SameSite=Lax");
  const policy = response.headers.get("Content-Security-Policy")?.split("; ");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).toContain("style-src 'self'");
  expect(policy).toContain(`form-action 'self' https://accounts.google.com ${new URL(params.redirect_uri).origin}`);
  expect(policy?.some(directive => directive.startsWith("script-src"))).toBe(false);
  const html = await response.text();
  const uri = params.redirect_uri;
  const redirectHost = new URL(uri).host;
  const clientName = uri === geminiUri ? "Gemini" : uri === claudeUri ? "Claude" : uri === grokUri ? "Grok Bot" :
    redirectHost === "chatgpt.com" ? "ChatGPT" : redirectHost;
  expect(html).toContain('<link rel="stylesheet" href="/assets/app.css">');
  expect(html).toContain('<header class="topbar"><div class="brand"><img class="brand-mark" src="/favicon.svg" alt="" width="24" height="24">Karte</div></header>');
  expect(html).not.toMatch(/<script|<nav|<a\s/i);
  expect(html).toContain(`<h1>${clientName} からの接続を許可しますか？</h1>`);
  if (params.resource?.startsWith(origin + "/@")) {
    const handle = new URL(params.resource).pathname.split("/")[1];
    expect(html).toContain("<title>Karte Personal への接続</title>");
    expect(html).toContain(`${clientName} に，Karte Personal（${handle}）のノートを読んだり書いたりすることを許可します．`);
  } else {
    expect(html).toContain("<title>Karte Team への接続</title>");
    const permission = params.scope?.includes("karte.write")
      ? "Karte Team の文書を読むことと，この Google アカウントに割り当てられたメンバーとして日報・メモを書くこと"
      : "Karte Team の文書を読むこと";
    expect(html).toContain(`<p>${clientName} に，${permission}を許可します．</p>`);
  }
  expect(html).toContain(`ログイン後は ${clientName} に戻ります．`);
  expect(html).toContain(`method="post" action="${startPath}"`);
  expect(html).toContain('<button class="button primary" type="submit">許可して Google でログイン</button>');
  expect(html).toContain(`<button class="button secondary" type="submit" formaction="${cancelPath}">キャンセル</button>`);
  const confirm = /name="confirm" value="([\w-]{43})"/.exec(html)?.[1];
  expect(confirm).toBeTruthy();
  return { confirm: confirm!, signed: getCookie(response, mcpCookie) };
}

function submitConfirmation(confirm: string, signed: string, from = origin, config = oauthEnv, path = startPath) {
  return oauthRequest(path, {
    method: "POST", headers: { Cookie: signed, Origin: from }, body: new URLSearchParams({ confirm }),
  }, config);
}

test("serves the icon files on an OAuth-only host", async () => {
  for (const [path, type] of [
    ["/favicon.svg", "image/svg+xml"], ["/favicon.ico", "image/x-icon"],
    ["/favicon-32x32.png", "image/png"], ["/apple-touch-icon.png", "image/png"],
  ]) {
    const icon = await oauthRequest(path);
    expect(icon.status, path).toBe(200);
    expect(icon.headers.get("Content-Type"), path).toBe(type);
  }
});

test("serves the consent stylesheet and follows either theme cookie on an OAuth-only host", async () => {
  const params = await authParams();
  const path = "/oauth/authorize?" + new URLSearchParams(params);
  expect((await oauthRequest("/guide")).status).toBe(404);
  const style = await oauthRequest("/assets/app.css");
  expect(style.status).toBe(200);
  expect(style.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
  for (const [cookie, theme] of [
    ["", ""], ["karte_theme=dark", ' data-theme="dark"'],
    ["karte_theme=dark; karte_theme_choice=hc", ' data-theme="hc"'],
    ["karte_theme=dark; karte_theme_choice=system", ""],
  ]) {
    const consent = await oauthRequest(path, { headers: { Cookie: cookie } });
    expect(consent.status).toBe(200);
    expect(await consent.text()).toContain(`<html lang="ja"${theme}>`);
  }
});

test.each([redirectUri, claudeUri, grokUri])("returns to %s after cancel without starting login", async uri => {
  const { state, ...params } = await authParams(uri, [uri]);
  const personal = uri === grokUri;
  const { confirm, signed } = await confirmation(personal
    ? { ...params, resource: origin + "/@my-notes/mcp" }
    : { ...params, state });
  const outbound = vi.fn();
  vi.stubGlobal("fetch", outbound);
  const result = await submitConfirmation(confirm, signed, origin, oauthEnv, cancelPath);
  expect(result.status).toBe(302);
  const target = new URL(result.headers.get("Location")!);
  expect(target.origin + target.pathname).toBe(uri);
  expect(Object.fromEntries(target.searchParams)).toEqual({
    error: "access_denied", iss: origin, ...(personal ? {} : { state }),
  });
  expect(result.headers.getSetCookie()).toEqual([`${mcpCookie}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  assertSecurity(result);
  expect(outbound).not.toHaveBeenCalled();
  expect(await db.DB.prepare("SELECT count(*) FROM oauth_grants").first("count(*)")).toBe(0);
});

test("requires a current registered redirect for cancel", async () => {
  const params = await authParams();
  const { confirm, signed } = await confirmation(params);
  await db.DB.prepare("UPDATE oauth_clients SET redirect_uris = ? WHERE client_id = ?")
    .bind(JSON.stringify([callbackUri]), params.client_id).run();
  const result = await submitConfirmation(confirm, signed, origin, oauthEnv, cancelPath);
  expect(result.status).toBe(400);
  expect(result.headers.get("Location")).toBeNull();
});

async function startOAuth(params: Record<string, string>, config = oauthEnv) {
  const { confirm, signed } = await confirmation(params, config);
  const response = await submitConfirmation(confirm, signed, origin, config);
  expect(response.status).toBe(302);
  const google = new URL(response.headers.get("Location")!);
  expect(google.origin).toBe("https://accounts.google.com");
  expect(google.searchParams.get("prompt")).toBe("select_account consent");
  expect(google.searchParams.get("client_id")).toBe(clientId);
  expect(google.searchParams.get("redirect_uri")).toBe(origin + "/auth/callback");
  return { google, signed: getCookie(response, mcpCookie) };
}

async function finishOAuth(flow: Awaited<ReturnType<typeof startOAuth>>, overrides: JWTPayload = {}, config = oauthEnv, resourceHint?: string) {
  const outbound = await mockGoogle(flow.google, overrides);
  const params = new URLSearchParams({ code: "synthetic-code", state: flow.google.searchParams.get("state")! });
  if (resourceHint !== undefined) params.set("resource", resourceHint);
  const response = await oauthRequest("/auth/callback?" + params, { headers: { Cookie: flow.signed } }, config);
  expect(outbound.mock.calls.some(([url]) => url === "https://oauth2.googleapis.com/token")).toBe(true);
  expect(response.status).toBe(302);
  expect(getCookie(response, sessionCookie)).toBe("");
  const target = new URL(response.headers.get("Location")!);
  expect(target.searchParams.get("state")).toBe(clientState);
  expect(target.searchParams.get("iss")).toBe(origin);
  return target;
}

function exchange(params: Record<string, string>, authorization?: string, config = oauthEnv) {
  const headers = authorization ? { Authorization: authorization } : undefined;
  return oauthRequest("/oauth/token", { method: "POST", headers, body: new URLSearchParams(params) }, config);
}

function oauthMcp(token: string, method = "tools/list", params?: object, config = oauthEnv) {
  return oauthRequest("/mcp", {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  }, config);
}

test("publishes OAuth discovery only on the configured HTTPS host when enabled", async () => {
  for (const path of [metadata, metadata + "/mcp"]) {
    expect(await (await oauthRequest(path)).json()).toMatchObject({
      resource, authorization_servers: [origin], scopes_supported: ["karte.read"],
    });
  }
  expect(await (await oauthRequest(serverMetadata)).json()).toEqual({
    issuer: origin, authorization_endpoint: origin + "/oauth/authorize", token_endpoint: origin + "/oauth/token",
    registration_endpoint: origin + "/oauth/register", response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post"], scopes_supported: ["karte.read", "karte.write"],
    authorization_response_iss_parameter_supported: true,
  });
  const unauthorized = await oauthMcp("invalid");
  expect(unauthorized.status).toBe(401);
  const challenge = `Bearer resource_metadata="${origin}${metadata}", scope="karte.read"`;
  expect(unauthorized.headers.get("WWW-Authenticate")).toBe(challenge);
  for (const method of ["GET", "HEAD"]) {
    const probe = await oauthRequest("/mcp", { method, headers: { Origin: "https://gemini.google.com" } });
    expect(probe.status).toBe(401);
    expect(probe.headers.get("WWW-Authenticate")).toBe(challenge);
    expect(probe.headers.get("Access-Control-Expose-Headers")).toBe("WWW-Authenticate");
    if (method === "HEAD") expect(await probe.text()).toBe("");
    expect((await oauthRequest("/mcp", { method, headers: { Authorization: "Bearer synthetic" } })).status).toBe(405);
  }
  for (const override of [
    { MCP_OAUTH: "off" }, { GOOGLE_OAUTH_CLIENT_SECRET: "" },
    { WEB_HOST: "other.example.test" },
  ]) {
    const config = { ...oauthEnv, ...override };
    for (const [path, method] of oauthRoutes) {
      const response = await oauthRequest(path, { method }, config);
      expect(response.status).toBe(404);
      expect(await response.text()).toBe("404 page not found\n");
    }
    const unauthorized = await oauthMcp("invalid", undefined, undefined, config);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("WWW-Authenticate")).toBe("Bearer");
  }
  expect((await oauthRequest("http://" + host + metadata)).status).toBe(404);
  expect((await oauthRequest("/mcp", { method: "POST", headers: { Origin: origin } })).status).toBe(401);
});

test("keeps the workers.dev host disabled even when configured as WEB_HOST", async () => {
  const workerHost = "karte.account.workers.dev";
  const config = { ...oauthEnv, WEB_HOST: workerHost };
  for (const [path, method] of oauthRoutes) {
    expect((await oauthRequest("https://" + workerHost + path, { method }, config)).status).toBe(404);
  }
  const unauthorized = await oauthRequest("https://" + workerHost + "/mcp", { method: "POST" }, config);
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get("WWW-Authenticate")).toBe("Bearer");
});

test("uses the web login callback when MCP OAuth is off", async () => {
  const config = { ...oauthEnv, MCP_OAUTH: "off", WEB_ALLOWED_DOMAINS: "example.test" };
  const result = await complete({}, config);
  expect(result.response.status).toBe(302);
  expect(result.response.headers.get("Location")).toBe("/");
  expect(result.cookie).toContain(sessionCookie + "=");
});

test("registers public clients despite requested secret authentication or extra metadata", async () => {
  for (const method of [undefined, "none", "client_secret_post", "client_secret_basic"]) {
    const response = await registerClient([redirectUri], {
      token_endpoint_auth_method: method, grant_types: ["authorization_code"], extra: { ignored: true },
    });
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ token_endpoint_auth_method: "none" });
  }
  for (const extra of [
    { token_endpoint_auth_method: "private_key_jwt" }, { grant_types: [] }, { grant_types: ["refresh_token"] },
    { grant_types: ["authorization_code", "client_credentials"] },
  ]) {
    expect(await (await registerClient([redirectUri], extra)).json()).toEqual({ error: "invalid_client_metadata" });
  }
});

test("registration is rate-limited and recovers in a later window", async () => {
  await db.DB.prepare("INSERT INTO oauth_registration_limit VALUES (1, unixepoch() / 60 + 1, 60)").run();
  const throttled = await registerClient();
  expect(throttled.status).toBe(429);
  expect(Number(throttled.headers.get("Retry-After"))).toBeGreaterThan(0);
  expect(await db.DB.prepare("SELECT count(*) AS total FROM oauth_clients").first("total")).toBe(0);
  await db.DB.prepare("UPDATE oauth_registration_limit SET window = unixepoch() / 60 - 1").run();
  expect((await registerClient()).status).toBe(201);
  expect(await db.DB.prepare("SELECT registrations FROM oauth_registration_limit").first("registrations")).toBe(1);
});

test("limits registration and validates the registered redirect before authorization", async () => {
  for (const uri of [
    "https://chatgpt.com.evil.test/connector/oauth/id", "http://chatgpt.com/connector/oauth/id",
    "https://chatgpt.com/connector/oauth/id?next=evil", "https://chatgpt.com/connector/oauth/../id",
    "https://claude.com/api/mcp/auth_callback", "http://localhost:3000/api/mcp/auth_callback",
    "http://claude.ai/api/mcp/auth_callback", "https://claude.ai:443/api/mcp/auth_callback",
    "https://claude.ai.evil.test/api/mcp/auth_callback", "https://claude.ai/api/mcp/auth_callback/",
    claudeUri + "?next=evil", claudeUri + "#fragment", claudeUri + "\n",
  ]) {
    expect(await (await registerClient([uri])).json()).toEqual({ error: "invalid_redirect_uri" });
  }
  expect(await (await registerClient([redirectUri, claudeUri])).json()).toEqual({ error: "invalid_redirect_uri" });
  expect((await registerClient(Array(5).fill(redirectUri))).status).toBe(400);
  expect((await registerClient([redirectUri], { client_name: "x".repeat(129) })).status).toBe(400);
  expect((await registerClient([redirectUri], { unknown: "x".repeat(8192) })).status).toBe(400);
  const params = await authParams(callbackUri);
  for (const invalid of [{ client_id: "b".repeat(43) }, { redirect_uri: callbackUri + "-other" }]) {
    const response = await authorize({ ...params, ...invalid });
    expect(response.status).toBe(400);
    expect(response.headers.get("Location")).toBeNull();
  }
  for (const invalid of [{ code_challenge_method: "" }, { code_challenge_method: "plain" }, { resource: origin }]) {
    const response = await authorize({ ...params, ...invalid });
    expect(response.status).toBe(302);
    const target = new URL(response.headers.get("Location")!);
    expect(target.href.split("?")[0]).toBe(callbackUri);
    expect(Object.fromEntries(target.searchParams)).toEqual({ state: clientState, iss: origin, error: "invalid_request" });
  }
  await startOAuth(params);
});

test("rejects Grok Bot redirect variants and mixed clients at registration", async () => {
  for (const redirects of [
    [grokUri + "?foo=bar"], [grokUri + "/"], [grokUri + "#x"], ["http://localhost:8787/other"],
    ["http://localhost:8788/callback"], ["http://127.0.0.1:8787/callback"], ["https://localhost:8787/callback"],
    ["http://localhost/callback"], [grokUri + "\n"], ["http://LOCALHOST:8787/callback"],
    [grokUri, redirectUri], [claudeUri, grokUri],
  ]) {
    const response = await registerClient(redirects);
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_redirect_uri" });
  }
});

test.each([claudeUri, grokUri])("connects %s to shared MCP through dynamic registration", async uri => {
  const params = await authParams(uri, [uri]);
  const rejected = await authorize({ ...params, redirect_uri: redirectUri });
  expect(rejected.status).toBe(400);
  expect(rejected.headers.get("Location")).toBeNull();

  const target = await finishOAuth(await startOAuth(params));
  expect(target.origin + target.pathname).toBe(uri);
  const code = target.searchParams.get("code");
  expect(code).toBeTruthy();
  const response = await exchange({
    grant_type: "authorization_code", code: code!, client_id: params.client_id,
    redirect_uri: uri, code_verifier: verifier,
  });
  expect(response.status).toBe(200);
  const issued = await response.json<{ access_token: string; scope: string }>();
  expect(issued.scope).toBe("karte.read");
  const mcp = await oauthMcp(issued.access_token);
  expect(mcp.status).toBe(200);
  const listed = await mcp.json<{ result: { tools: { name: string }[] } }>();
  expect(listed.result.tools.map(tool => tool.name).sort()).toEqual(["karte_history", "karte_read", "karte_search"]);
});

test.each([
  [redirectUri, "KTM-0001"], [redirectUri, "KTO-0001"], [claudeUri, "KTO-0001"],
])("OAuth write consent for %s and %s is revoked when its member assignment changes", async (uri, member) => {
  const params = { ...await authParams(uri, [uri]), scope: "karte.read karte.write" };
  const unmapped = await finishOAuth(await startOAuth(params));
  expect(unmapped.searchParams.get("error")).toBe("access_denied");
  await db.DB.prepare("INSERT INTO oauth_write_members VALUES (?, ?)").bind(email, member).run();
  const target = await finishOAuth(await startOAuth(params));
  const code = target.searchParams.get("code")!;
  expect(code).toBeTruthy();
  const response = await exchange({
    grant_type: "authorization_code", code, client_id: params.client_id, redirect_uri: uri, code_verifier: verifier,
  });
  expect(response.status).toBe(200);
  const issued = await response.json<{ access_token: string; refresh_token: string; scope: string }>();
  expect(issued.scope).toBe("karte.read karte.write");
  const listed = await (await oauthMcp(issued.access_token)).json<{ result: { tools: { name: string }[] } }>();
  expect(listed.result.tools.map(tool => tool.name)).toContain("karte_write_note");
  const mismatch = await oauthMcp(issued.access_token, "tools/call", {
    name: "karte_write_note", arguments: { member_id: "KT-0001", slug: "test", content: "synthetic" },
  });
  expect(await mismatch.text()).toContain("member_mismatch");
  await db.DB.prepare("UPDATE oauth_write_members SET member_id = 'KT-0001' WHERE email = ?").bind(email).run();
  const downgraded = await (await oauthMcp(issued.access_token)).json<{ result: { tools: { name: string }[] } }>();
  expect(downgraded.result.tools.map(tool => tool.name).sort()).toEqual(["karte_history", "karte_read", "karte_search"]);
  const refresh = { grant_type: "refresh_token", client_id: params.client_id, refresh_token: issued.refresh_token };
  const refreshed = await exchange(refresh);
  expect(refreshed.status).toBe(200);
  expect(await refreshed.json()).toMatchObject({ scope: "karte.read" });
  expect(await db.DB.prepare("SELECT write_member FROM oauth_grants").first("write_member")).toBeNull();
});

test("links a dedicated Gemini account with an exact redirect, client secret, and stable refresh token", async () => {
  const client_id = "c".repeat(43);
  const client_secret = "s".repeat(43);
  await db.DB.prepare(`INSERT INTO oauth_clients
    (client_id, redirect_uris, gemini_email, gemini_member_id, client_secret_sha256) VALUES (?, ?, ?, ?, ?)`)
    .bind(client_id, JSON.stringify([geminiUri]), email, "KTG-0001", await sha256(client_secret)).run();
  expect((await registerClient([geminiUri])).status).toBe(400);
  const params = { ...await authParams(), client_id, redirect_uri: geminiUri };
  for (const redirect_uri of [geminiUri + "-different", redirectUri]) {
    const denied = await authorize({ ...params, redirect_uri });
    expect(denied.status).toBe(400);
    expect(denied.headers.get("Location")).toBeNull();
  }
  const personal = await authorize({ ...params, resource: origin + "/@my-notes/mcp" });
  expect(new URL(personal.headers.get("Location")!).searchParams.get("error")).toBe("invalid_target");
  const other = await finishOAuth(await startOAuth(params), { email: "other@example.test" });
  expect(other.searchParams.get("error")).toBe("access_denied");
  const linked = await finishOAuth(await startOAuth(params));
  const code = {
    client_id, grant_type: "authorization_code", code: linked.searchParams.get("code")!,
    code_verifier: verifier, redirect_uri: geminiUri,
  };
  for (const secret of ["", "x".repeat(43)]) {
    expect(await (await exchange({ ...code, client_secret: secret })).json()).toEqual({ error: "invalid_client" });
  }
  const issued = await (await exchange({ ...code, client_secret })).json<{ access_token: string; refresh_token: string; scope: string }>();
  expect(issued.scope).toBe("karte.read");
  expect((await oauthMcp(issued.access_token)).status).toBe(401);
  await db.DB.prepare("INSERT INTO config (key, value) VALUES ('policy', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify({ protocol_version: "1.0", actors: {
      "agent:gemini:ktg-0001": { sensitivity_ceiling: "public", projects: ["showcase", "agents"], capabilities: ["search", "read", "write"] },
    } })).run();
  const tools = await (await oauthMcp(issued.access_token)).json<{ result: { tools: { name: string }[] } }>();
  expect(tools.result.tools.map(tool => tool.name).sort()).toEqual(["karte_history", "karte_read", "karte_search"]);
  const refresh = { client_id, client_secret, grant_type: "refresh_token", refresh_token: issued.refresh_token };
  for (let attempt = 0; attempt < 2; attempt++) {
    const renewed = await (await exchange(refresh)).json<{ refresh_token: string }>();
    expect(renewed.refresh_token).toBe(issued.refresh_token);
  }
  const write = await finishOAuth(await startOAuth({ ...params, scope: "karte.read karte.write" }));
  const writeToken = await (await exchange({ ...code, code: write.searchParams.get("code")!, client_secret }))
    .json<{ access_token: string; scope: string }>();
  expect(writeToken.scope).toBe("karte.read karte.write");
  const mismatch = await oauthMcp(writeToken.access_token, "tools/call", {
    name: "karte_write_note", arguments: { member_id: "KTM-0001", slug: "test", content: "synthetic", sensitivity: "public" },
  });
  expect(await mismatch.text()).toContain("member_mismatch");
  await db.DB.prepare("DELETE FROM oauth_clients WHERE client_id = ?").bind(client_id).run();
  expect((await oauthMcp(writeToken.access_token)).status).toBe(401);
  expect((await exchange(refresh)).status).toBe(400);
});

test("accepts the default resource and supported scopes, and binds confirmation to the request", async () => {
  const { resource: _resource, scope: _scope, ...params } = await authParams();
  const first = await confirmation(params);
  const second = await confirmation({ ...params, state: "other", scope: " karte.read  karte.read " });
  await confirmation({ ...params, scope: "" });
  const rejected = await authorize({ ...params, scope: "karte.read unknown" });
  expect(new URL(rejected.headers.get("Location")!).searchParams.get("error")).toBe("invalid_scope");
  for (const path of [startPath, cancelPath]) {
    for (const response of [
      await submitConfirmation(first.confirm, "", origin, oauthEnv, path),
      await submitConfirmation(first.confirm, first.signed + "x", origin, oauthEnv, path),
      await submitConfirmation(first.confirm, second.signed, origin, oauthEnv, path),
      await submitConfirmation(first.confirm, first.signed, "https://other.example.test", oauthEnv, path),
      await submitConfirmation(first.confirm, first.signed, "null", oauthEnv, path),
    ]) {
      expect(response.status).toBe(403);
      expect(response.headers.get("Location")).toBeNull();
    }
  }
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 301_000);
  expect((await submitConfirmation(first.confirm, first.signed)).status).toBe(403);
  expect((await submitConfirmation(first.confirm, first.signed, origin, oauthEnv, cancelPath)).status).toBe(403);
});

test("binds the Google callback to the browser and requires an approved hosted email", async () => {
  const params = await authParams();
  const flow = await startOAuth(params);
  const query = new URLSearchParams({ code: "synthetic-code", state: flow.google.searchParams.get("state")! });
  expect((await oauthRequest("/auth/callback?" + query)).status).toBe(404);
  for (const identity of [
    { email: "other@example.test" }, { hd: "other.example.test" }, { email_verified: false },
  ]) {
    const target = await finishOAuth(flow, identity);
    expect(target.href.split("?")[0]).toBe(redirectUri);
    expect(target.searchParams.get("error")).toBe("access_denied");
    expect(target.searchParams.has("code")).toBe(false);
  }
});

test("exchanges a code once, rotates refresh tokens and enforces the MCP read grant", async () => {
  const params = await authParams();
  const target = await finishOAuth(await startOAuth(params));
  expect(target.href.split("?")[0]).toBe(redirectUri);
  const code = target.searchParams.get("code")!;
  expect(code).toBeTruthy();
  const grant = {
    grant_type: "authorization_code", code, client_id: params.client_id, redirect_uri: redirectUri, code_verifier: verifier,
  };
  for (const invalid of [
    { code_verifier: "b".repeat(43) }, { redirect_uri: callbackUri }, { client_id: "b".repeat(43) },
  ]) {
    expect(await (await exchange({ ...grant, ...invalid })).json()).toEqual({ error: "invalid_grant" });
  }
  expect(await (await exchange({ ...grant, resource: origin })).json()).toEqual({ error: "invalid_target" });
  await db.DB.prepare("UPDATE oauth_grants SET code_expires = 0").run();
  expect(await (await exchange(grant)).json()).toEqual({ error: "invalid_grant" });
  await db.DB.prepare("UPDATE oauth_grants SET code_expires = unixepoch() + 60").run();
  const { client_id, ...withoutClient } = grant;
  const basic = "Basic " + btoa(client_id + ":");
  for (const authorization of ["Basic " + btoa(client_id + ":secret"), "Basic /", "Bearer other"]) {
    expect(await (await exchange(grant, authorization)).json()).toEqual({ error: "invalid_client" });
  }
  expect(await (await exchange({ ...grant, client_id: "b".repeat(43) }, basic)).json()).toEqual({ error: "invalid_client" });
  expect(await (await exchange({ ...grant, client_secret: "secret" })).json()).toEqual({ error: "invalid_request" });
  expect(await (await exchange({ ...grant, scope: "unknown" })).json()).toEqual({ error: "invalid_scope" });
  const response = await exchange(withoutClient, basic);
  expect(response.status).toBe(200);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const issued = await response.json<{ access_token: string; refresh_token: string; expires_in: number }>();
  expect(issued.expires_in).toBe(3600);
  expect(await db.DB.prepare("SELECT code_hash, access_hash, refresh_hash FROM oauth_grants").first()).toEqual({
    code_hash: await sha256(code), access_hash: await sha256(issued.access_token), refresh_hash: await sha256(issued.refresh_token),
  });
  const access = issued.access_token;
  const listed = await (await oauthMcp(access)).json<{ result: { tools: { name: string }[] } }>();
  expect(listed.result.tools.map(tool => tool.name).sort()).toEqual(["karte_history", "karte_read", "karte_search"]);
  for (const id of ["confidential", "restricted"]) {
    await db.DB.batch([
      db.DB.prepare(`INSERT INTO docs (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at,
        sha256, md5, size, body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
        VALUES (?1, 'content/' || ?1 || '.md', ?1, ?2, 'example', 'note', ?1, '[]', '2026-01-02', 'hash', 'md5', 100, 'synthetic',
        ?2, '[]', '[]', 'example', 'note', '2026-01-02', 0)`).bind(id, "synthetic-" + id),
      db.DB.prepare("INSERT INTO search_bodies VALUES (?, 'synthetic')").bind(id),
    ]);
  }
  const search = await oauthMcp(access, "tools/call", {
    name: "karte_search", arguments: { query: "synthetic", sensitivity: "restricted" },
  });
  const searchBody = await search.json<{ result: { content: { text: string }[] } }>();
  expect(JSON.parse(searchBody.result.content[0].text).results.map((row: { doc_id: string }) => row.doc_id))
    .toEqual(["confidential"]);
  expect(await db.AUDIT.prepare("SELECT actor_id FROM audit_events WHERE operation = 'search'").first("actor_id"))
    .toBe("user:" + email);
  const write = await oauthMcp(access, "tools/call", {
    name: "karte_write_note", arguments: { member_id: "KT-0001", slug: "test", content: "synthetic" },
  });
  expect(await write.json()).toMatchObject({ result: { isError: true } });
  expect((await oauthMcp(access, undefined, undefined, { ...oauthEnv, MCP_OAUTH_ALLOWED_EMAILS: "other@example.test" })).status)
    .toBe(401);
  const closed = { ...oauthEnv, BETA_HOST: host, WEB_ALLOWED_EMAILS: "", WEB_ALLOWED_DOMAINS: "", MCP_OAUTH_ALLOWED_EMAILS: "" };
  for (const path of ["/", "/auth/login", "/auth/callback"]) {
    expect((await request(path, undefined, closed)).status).toBe(404);
  }
  expect((await oauthRequest(serverMetadata, undefined, closed)).status).toBe(200);
  expect((await oauthMcp(access, undefined, undefined, closed)).status).toBe(401);
  expect((await oauthMcp(issued.refresh_token)).status).toBe(401);

  const refresh = { grant_type: "refresh_token", client_id: params.client_id, refresh_token: issued.refresh_token };
  expect(await (await exchange({ ...refresh, scope: "karte.read unknown" })).json()).toEqual({ error: "invalid_scope" });
  const rotated = await exchange({ ...refresh, scope: "karte.read karte.read", client_secret: "" });
  expect(rotated.status).toBe(200);
  const replacement = await rotated.json<{ access_token: string; refresh_token: string }>();
  expect(replacement.refresh_token).not.toBe(issued.refresh_token);
  expect((await oauthMcp(access)).status).toBe(401);
  expect((await oauthMcp(replacement.access_token)).status).toBe(200);
  const replacementGrant = { ...refresh, refresh_token: replacement.refresh_token, scope: "" };
  const next = await exchange(replacementGrant);
  expect(next.status).toBe(200);
  const latest = await next.json<{ access_token: string; refresh_token: string }>();
  expect(await (await exchange({ ...grant, code_verifier: "b".repeat(43) })).json()).toEqual({ error: "invalid_grant" });
  expect((await oauthMcp(latest.access_token)).status).toBe(200);
  expect(await (await exchange(grant)).json()).toEqual({ error: "invalid_grant" });
  expect((await oauthMcp(latest.access_token)).status).toBe(401);
  expect(await (await exchange({ ...refresh, refresh_token: latest.refresh_token })).json())
    .toEqual({ error: "invalid_grant" });

  const fresh = await finishOAuth(await startOAuth(params));
  const freshGrant = { ...grant, code: fresh.searchParams.get("code")! };
  const attempts = await Promise.all([exchange(freshGrant), exchange(freshGrant)]);
  expect(attempts.map(({ status }) => status).sort()).toEqual([200, 400]);
  const concurrent = await attempts.find(({ status }) => status === 200)!.json<typeof latest>();
  expect((await oauthMcp(concurrent.access_token)).status).toBe(401);
  expect(await (await exchange({ ...refresh, refresh_token: concurrent.refresh_token })).json())
    .toEqual({ error: "invalid_grant" });

  const expiringCode = await finishOAuth(await startOAuth(params));
  const expiring = await (await exchange({ ...grant, code: expiringCode.searchParams.get("code")! })).json<typeof latest>();
  expect((await oauthMcp(expiring.access_token)).status).toBe(200);
  await db.DB.prepare("UPDATE oauth_grants SET access_expires = 0, refresh_expires = 0").run();
  expect((await oauthMcp(expiring.access_token)).status).toBe(401);
  expect(await (await exchange({ ...refresh, refresh_token: expiring.refresh_token })).json())
    .toEqual({ error: "invalid_grant" });
});

test.each([false, true])("revokes a grant when a used refresh token is replayed (concurrent: %s)", async (concurrent) => {
  const params = await authParams();
  const target = await finishOAuth(await startOAuth(params));
  const issued = await exchange({
    grant_type: "authorization_code", code: target.searchParams.get("code")!,
    client_id: params.client_id, redirect_uri: redirectUri, code_verifier: verifier,
  });
  expect(issued.status).toBe(200);
  type Tokens = { access_token: string; refresh_token: string };
  const original = await issued.json<Tokens>();
  const refresh = { grant_type: "refresh_token", client_id: params.client_id, refresh_token: original.refresh_token };
  let rotated: Response;
  let replay: Response;
  if (concurrent) {
    const attempts = await Promise.all([exchange(refresh), exchange(refresh)]);
    [rotated, replay] = attempts.sort((a, b) => a.status - b.status);
  } else {
    rotated = await exchange(refresh);
    expect(rotated.status).toBe(200);
    const replacement = await rotated.clone().json<Tokens>();
    expect(await (await exchange({ ...refresh, client_id: "b".repeat(43) })).json()).toEqual({ error: "invalid_grant" });
    expect((await oauthMcp(replacement.access_token)).status).toBe(200);
    replay = await exchange(refresh);
  }
  expect(rotated.status).toBe(200);
  expect(replay.status).toBe(400);
  expect(await replay.json()).toEqual({ error: "invalid_grant" });
  const replacement = await rotated.json<Tokens>();
  expect((await oauthMcp(replacement.access_token)).status).toBe(401);
  expect(await (await exchange({ ...refresh, refresh_token: replacement.refresh_token })).json())
    .toEqual({ error: "invalid_grant" });
});

test("shows a sync notice above the signed-in workspace only when needed", async () => {
  const { cookie } = await complete();
  const signedIn = { headers: { Cookie: cookie } };
  const beta = { ...env, BETA_HOST: host };
  const stale = "Drive との同期が止まっています．表示が古いかもしれません．";
  const relogin = "Google の許可が切れました．運用者に連絡してください．";

  expect(await (await request("/", signedIn)).text()).not.toContain(stale);
  await env.DB.prepare("INSERT INTO config VALUES ('sync_health', ?)").bind(JSON.stringify({
    lastSyncAt: new Date().toISOString(), ok: true, reason: null,
  })).run();
  expect(await (await request("/", signedIn, beta)).text()).not.toContain(stale);

  await env.DB.prepare("UPDATE config SET value = json_set(value, '$.lastSyncAt', ?) WHERE key = 'sync_health'")
    .bind(new Date(Date.now() - 31 * 60 * 1000).toISOString()).run();
  const old = await (await request("/", signedIn)).text();
  expect(old).toContain(`role="status">${stale}</p><main class="workspace list-only">`);

  await env.DB.prepare("UPDATE sync_state SET failures = 1, last_error = 'synthetic-private-detail'").run();
  await env.DB.prepare("UPDATE config SET value = json_set(value, '$.reason', 'relogin') WHERE key = 'sync_health'").run();
  const failed = await (await request("/", signedIn, beta)).text();
  expect(failed).toContain(relogin);
  expect(failed).not.toContain(stale);
  expect(failed).not.toContain("synthetic-private-detail");
  const anonymous = await request("/", undefined, beta);
  expect(anonymous.status).toBe(200);
  expect(await anonymous.text()).not.toContain(relogin);
});

test("renders CSV imports only in readable notes and outside Markdown code", async () => {
  const config = { ...env, DRIVE_ROOT_FOLDER_ID: "csv-root" };
  const { cookie } = await complete({}, config);
  const headers = { Cookie: cookie };
  const body = [
    "表の前",
    '@import(type="csv" path="data/csv/metrics.csv", select="値,名前")',
    "表の後",
    "",
    "@import nearby.csv",
    "",
    "@import content/tables/other.csv",
    "",
    "@import missing.csv",
    "@import bad.csv",
    "@import large.csv",
    "@import wide.csv",
    "@import tall.csv",
    "",
    "```text",
    "@import nearby.csv",
    "```",
    "",
    "~~~",
    "@import nearby.csv",
    "~~~",
    "",
    "    @import nearby.csv",
    "",
    "`@import nearby.csv`",
    "",
    "``multiline",
    "@import nearby.csv",
    "code``",
    "",
    "| 普通の表 |",
    "| --- |",
    "| Markdown |",
  ].join("\n");
  const note = (id: string, sensitivity: string, source: string) => db.DB.prepare(`INSERT INTO docs
    (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256, md5, size,
     body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
    VALUES (?1, 'content/notes/note.md', ?1, ?1, 'example', 'note', ?2, '[]', '2026-01-02', '', '', 0,
            ?3, ?1, '', '[]', 'example', 'note', '2026-01-02', 1)`).bind(id, sensitivity, source);
  const csv = (path: string, contents: string | null, sensitivity = "internal", issue: string | null = null) =>
    db.DB.prepare("INSERT INTO csv_files VALUES (?, ?, ?, ?, ?, 1)").bind(path, path, sensitivity, contents, issue);
  const boundaries = [
    "@import content/data/csv/metrics.csv",
    "@import content/inbox/no.csv",
    "@import ../data/csv/metrics.csv",
    "@import /content/tables/other.csv",
    "@import https://example.test/no.csv",
    "@import content\\tables\\other.csv",
    "@import content/%2e%2e/tables/other.csv",
  ].join("\n");
  await db.DB.batch([
    db.DB.prepare("UPDATE sync_state SET root_id = 'csv-root', generation = 1, rebuild = 0"),
    note("csv-note", "internal", body),
    note("public-note", "public", boundaries + "\n@import content/tables/other.csv"),
    note("private-note", "confidential", body),
    note("path-note", "internal", boundaries),
    csv("content/data/csv/metrics.csv", '名前,値,除外\r\n"りんご,青森","一行目\r\n二行目 ""引用""",SKIPPED\r\n'),
    csv("content/notes/nearby.csv", "名前\n<svg>&値"),
    csv("content/tables/other.csv", "支店\n外部向け", "public"),
    csv("content/inbox/no.csv", "HIDDEN"),
    csv("content/notes/bad.csv", '見出し\n"閉じていない'),
    csv("content/notes/large.csv", null, "internal", "size"),
    csv("content/notes/wide.csv", Array(51).fill("列").join(",")),
    csv("content/notes/tall.csv", "列\n".repeat(502)),
    csv("../data/csv/metrics.csv", "HIDDEN", "public"),
    csv("/content/tables/other.csv", "HIDDEN", "public"),
    csv("https://example.test/no.csv", "HIDDEN", "public"),
    csv("content\\tables\\other.csv", "HIDDEN", "public"),
    csv("content/%2e%2e/tables/other.csv", "HIDDEN", "public"),
  ]);
  const response = await request("/doc/csv-note", { headers }, config);
  assertSecurity(response);
  const html = await response.text();
  expect(html.match(/<table class="csv">/g)).toHaveLength(3);
  expect(html).toContain("<p>表の前</p>");
  expect(html).toContain("<p>表の後</p>");
  expect(html).toContain("<th>値</th><th>名前</th>");
  expect(html).toContain("<td>一行目\n二行目 &quot;引用&quot;</td><td>りんご,青森</td>");
  expect(html).toContain("<td>&lt;svg&gt;&amp;値</td>");
  expect(html).toContain("<table>");
  expect(html).not.toMatch(/SKIPPED|<svg>/);
  expect(html).toContain("<pre><code");
  expect(html).toContain("<code>@import nearby.csv</code>");
  expect(html).toContain("<code>multiline @import nearby.csv code</code>");
  expect(html).toContain("CSV が見つからないか，表示できません．");
  expect(html).toContain("CSV の形式を確認してください．");
  expect(html).toContain("CSV のサイズが大きすぎます．");
  expect(html.match(/CSV の行や列が多すぎます．/g)).toHaveLength(2);

  const publicHtml = await (await request("/doc/public-note", { headers }, config)).text();
  expect(publicHtml.match(/<table class="csv">/g)).toHaveLength(1);
  expect(publicHtml).toContain("外部向け");
  expect(publicHtml).not.toMatch(/HIDDEN|りんご/);
  const pathHtml = await (await request("/doc/path-note", { headers }, config)).text();
  expect(pathHtml.match(/<table class="csv">/g)).toHaveLength(1);
  expect(pathHtml).not.toContain("HIDDEN");
  expect((await request("/doc/private-note", { headers }, config)).status).toBe(404);
  const wrongRoot = await request("/doc/csv-note", { headers }, { ...config, DRIVE_ROOT_FOLDER_ID: "other-root" });
  expect(await wrongRoot.text()).not.toContain("<table class=\"csv\">");
  const list = await (await request("/?q=りんご", { headers }, config)).text();
  expect(list).toContain("「りんご」に一致する文書はありません．");
});

const personalMcpPath = "/@my-notes/mcp";
const personalResource = origin + personalMcpPath;
const openSignup = { ...oauthEnv, MCP_OAUTH_ALLOWED_EMAILS: "", PERSONAL_OPEN_SIGNUP: "on" };
const closedSignup = { ...openSignup, PERSONAL_OPEN_SIGNUP: "off" };

function addHandle(handle: string, owner = email) {
  return db.DB.prepare("INSERT INTO personal_users VALUES (?, ?, datetime('now'), datetime('now'))")
    .bind(owner, handle).run();
}

function personalRequest(token: string, config: Env = openSignup, path = personalMcpPath, tool?: string, args?: object) {
  return oauthRequest(path, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0", id: 1, method: tool ? "tools/call" : "ping",
      params: tool ? { name: tool, arguments: args } : undefined,
    }),
  }, config);
}

test("discovers personal OAuth without looking up whether a handle exists", async () => {
  await addHandle("my-notes");
  for (const path of [personalMcpPath, "/@unknown/mcp"]) {
    const response = await oauthRequest(metadata + path, undefined, openSignup);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      resource: origin + path, authorization_servers: [origin],
      scopes_supported: ["karte.read"], bearer_methods_supported: ["header"],
    });
    const unauthorized = await personalRequest("invalid", openSignup, path);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("WWW-Authenticate"))
      .toBe(`Bearer resource_metadata="${origin}${metadata}${path}", scope="karte.read"`);
  }
  for (const path of ["/@My-notes/mcp", "/@admin/mcp", "/@a--b/mcp", "/@%6Dine/mcp"]) {
    expect((await oauthRequest(metadata + path, undefined, openSignup)).status).toBe(404);
    const unauthorized = await personalRequest("invalid", openSignup, path);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("WWW-Authenticate")).toBe("Bearer");
  }
  const wrongMethod = await oauthRequest(metadata + personalMcpPath, { method: "POST" }, openSignup);
  expect(wrongMethod.status).toBe(405);
  expect(wrongMethod.headers.get("Allow")).toBe("GET");
  const disabled = { ...openSignup, MCP_OAUTH: "off" };
  expect((await oauthRequest(metadata + personalMcpPath, undefined, disabled)).status).toBe(404);
  expect((await oauthRequest(metadata + personalMcpPath, { method: "POST" }, disabled)).status).toBe(404);
  expect((await personalRequest("invalid", disabled)).headers.get("WWW-Authenticate")).toBe("Bearer");
});

test.each([redirectUri, claudeUri, grokUri])("connects %s to personal notes with Google", async uri => {
  await addHandle("my-notes");
  await addHandle("someone", "someone@example.test");
  await db.DB.prepare(`INSERT INTO personal_docs VALUES
    ('someone', 'other-note', 'Personal note', 'Private body', 'personal note', 'private body', datetime('now'), datetime('now'))`).run();
  const scope = uri === claudeUri ? "karte.read karte.write" : "karte.read";
  const params = { ...await authParams(uri, [uri]), resource: personalResource, scope };
  const flow = await startOAuth(params, openSignup);
  const disabled = { ...openSignup, MCP_OAUTH: "off" };
  const callback = new URLSearchParams({ state: flow.google.searchParams.get("state")!, code: "synthetic-code" });
  const inactive = await oauthRequest("/auth/callback?" + callback, { headers: { Cookie: flow.signed } }, disabled);
  expect(inactive.status).toBe(403);
  expect(inactive.headers.get("Location")).toBeNull();
  const target = await finishOAuth(flow, { hd: undefined }, openSignup, uri === claudeUri ? resource : undefined);
  expect(target.origin + target.pathname).toBe(uri);
  const code = target.searchParams.get("code");
  expect(code).toBeTruthy();
  const grant = {
    grant_type: "authorization_code", code: code!, client_id: params.client_id,
    redirect_uri: uri, code_verifier: verifier,
  };
  expect((await exchange(grant, undefined, disabled)).status).toBe(404);
  for (const [resource, error] of [
    ["", "invalid_target"], [origin + "/@admin/mcp", "invalid_target"],
    [origin + "/@My-notes/mcp", "invalid_target"], [origin + "/mcp", "invalid_grant"],
    [origin + "/@someone/mcp", "invalid_grant"],
  ]) {
    expect(await (await exchange({ ...grant, resource }, undefined, openSignup)).json()).toEqual({ error });
  }
  const response = await exchange(uri === claudeUri ? { ...grant, resource: personalResource, scope } : grant, undefined, openSignup);
  expect(response.status).toBe(200);
  const tokens = await response.json<{ access_token: string; refresh_token: string; scope: string }>();
  expect(tokens.scope).toBe(scope);
  expect(await db.DB.prepare("SELECT resource, write_member FROM oauth_grants").first())
    .toEqual({ resource: personalResource, write_member: null });
  const call = async (name: string, args: object) => {
    const response = await personalRequest(tokens.access_token, openSignup, personalMcpPath, name, args);
    expect(response.status).toBe(200);
    const rpc = await response.json<{ result: { content: { text: string }[] } }>();
    return JSON.parse(rpc.result.content[0].text);
  };
  const { doc_id } = await call("karte_write_note", { title: "Personal note", body: "Original", prefix: "KT" });
  expect(doc_id).toMatch(/^KT-[0-9a-f-]{36}$/);
  expect(await call("karte_search", { query: "Personal" })).toEqual({ status: "ok", results: [{ doc_id, title: "Personal note" }] });
  expect(await call("karte_search", { query: "Original" })).toEqual({ status: "ok", results: [{ doc_id, title: "Personal note" }] });
  for (const query of ["kt-", doc_id.slice(1, 8).toUpperCase()]) {
    expect(await call("karte_search", { query })).toEqual({ status: "ok", results: [{ doc_id, title: "Personal note" }] });
  }
  for (const query of ["%", "_", "other-note"]) {
    expect(await call("karte_search", { query })).toEqual({ status: "ok", results: [] });
  }
  expect(await call("karte_read", { id: "other-note" })).toMatchObject({ status: "not_found" });
  expect(await call("karte_edit", { id: "other-note", title: "Updated", body: "Revised" })).toMatchObject({ status: "not_found" });
  expect(await call("karte_read", { doc_id })).toMatchObject({ document: { doc_id, body: "Original" } });
  expect(await call("karte_edit", { doc_id, title: "Updated", body: "Revised" })).toMatchObject({ status: "ok", doc_id });
  expect(await call("karte_read", { doc_id })).toMatchObject({ document: { doc_id, body: "Revised" } });
  expect((await db.DB.prepare("SELECT owner_handle FROM personal_docs WHERE doc_id = ?").bind(doc_id).all()).results)
    .toEqual([{ owner_handle: "my-notes" }]);
  expect((await oauthMcp(tokens.access_token, undefined, undefined, openSignup)).status).toBe(401);
  expect((await personalRequest(tokens.access_token, openSignup, "/@someone/mcp")).status).toBe(401);

  expect((await personalRequest(tokens.access_token, openSignup, "/@admin/mcp")).status).toBe(401);
  expect((await personalRequest(tokens.access_token, disabled)).status).toBe(401);

  const shared = await finishOAuth(await startOAuth({ ...params, resource, scope: "karte.read" }));
  const sharedResponse = await exchange({ ...grant, code: shared.searchParams.get("code")! });
  expect(sharedResponse.status).toBe(200);
  const sharedTokens = await sharedResponse.json<{ access_token: string }>();
  expect((await personalRequest(sharedTokens.access_token, oauthEnv)).status).toBe(401);

  const refresh = { grant_type: "refresh_token", client_id: params.client_id, refresh_token: tokens.refresh_token };
  expect(await (await exchange({ ...refresh, resource }, undefined, openSignup)).json()).toEqual({ error: "invalid_grant" });
  const rotated = await exchange({ ...refresh, scope }, undefined, openSignup);
  expect(rotated.status).toBe(200);
  const fresh = await rotated.json<typeof tokens>();
  expect(fresh.scope).toBe(scope);
  expect(fresh.refresh_token).not.toBe(tokens.refresh_token);
  expect((await personalRequest(tokens.access_token)).status).toBe(401);
  expect((await personalRequest(fresh.access_token)).status).toBe(200);
  expect((await personalRequest(fresh.access_token, closedSignup)).status).toBe(401);
  const refreshAgain = { ...refresh, refresh_token: fresh.refresh_token, resource: personalResource };
  expect(await (await exchange(refreshAgain, undefined, closedSignup)).json()).toEqual({ error: "invalid_grant" });
  await db.DB.prepare("UPDATE personal_users SET email = ? WHERE handle = ?")
    .bind("new@example.test", "my-notes").run();
  expect((await personalRequest(fresh.access_token)).status).toBe(401);
  expect(await (await exchange(refreshAgain, undefined, openSignup)).json()).toEqual({ error: "invalid_grant" });
});

test("requires personal workspace ownership, permission and a verified Google email", async () => {
  await addHandle("my-notes");
  await addHandle("someone", "someone@example.test");
  const params = await authParams();
  for (const [path, identity, config] of [
    ["/@someone/mcp", {}, openSignup],
    ["/@unknown/mcp", {}, openSignup],
    [personalMcpPath, { email_verified: false }, openSignup],
    [personalMcpPath, { hd: undefined }, { ...closedSignup, WEB_ALLOWED_DOMAINS: "example.test" }],
    [personalMcpPath, {}, { ...closedSignup, WEB_ALLOWED_DOMAINS: "" }],
  ] as const) {
    const target = await finishOAuth(await startOAuth({ ...params, resource: origin + path }, config), identity, config);
    expect(target.searchParams.get("error")).toBe("access_denied");
    expect(target.searchParams.has("code")).toBe(false);
  }
  expect(await db.DB.prepare("SELECT count(*) AS count FROM oauth_grants").first("count")).toBe(0);

  const domain = { ...closedSignup, WEB_ALLOWED_DOMAINS: "example.test" };
  const target = await finishOAuth(await startOAuth({ ...params, resource: personalResource }, domain), {}, domain);
  const response = await exchange({
    grant_type: "authorization_code", code: target.searchParams.get("code")!,
    client_id: params.client_id, redirect_uri: redirectUri, code_verifier: verifier,
  }, undefined, domain);
  expect(response.status).toBe(200);
  const tokens = await response.json<{ access_token: string }>();
  expect((await personalRequest(tokens.access_token, domain)).status).toBe(200);
  expect((await personalRequest(tokens.access_token, { ...domain, WEB_ALLOWED_DOMAINS: "" })).status).toBe(401);
});

test("rejects personal OAuth redirects outside the configured client patterns", async () => {
  await addHandle("my-notes");
  const params = { ...await authParams(), resource: personalResource };
  for (const uri of ["https://client.example.test/mcp/callback", redirectUri + "\n", claudeUri + "\n", grokUri + "\n"]) {
    expect((await registerClient([uri])).status).toBe(400);
    await db.DB.prepare("UPDATE oauth_clients SET redirect_uris = ? WHERE client_id = ?")
      .bind(JSON.stringify([uri]), params.client_id).run();
    const response = await authorize({ ...params, redirect_uri: uri }, openSignup);
    expect(response.status).toBe(400);
    expect(response.headers.get("Location")).toBeNull();
  }
});

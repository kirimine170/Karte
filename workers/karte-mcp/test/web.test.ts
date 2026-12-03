import { applyD1Migrations, type D1Migration, reset } from "cloudflare:test";
import { env as bindings } from "cloudflare:workers";
import { base64url, exportJWK, generateKeyPair, SignJWT, type JWTPayload } from "jose";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import worker from "../src/index";
import { decode, encode, sha256, type Env } from "../src/shared";
import { loginCookie, sessionCookie } from "../src/web/auth";

const db = bindings as Env & { DOC_MIGRATIONS: D1Migration[]; AUDIT_MIGRATIONS: D1Migration[] };
const host = "karte.example.test";
const origin = "https://" + host;
const email = "reader@example.test";
const clientId = "synthetic-client";
const clientSecret = "synthetic-client-secret";
const env: Env = {
  ...db, WEB_HOST: host, GOOGLE_OAUTH_CLIENT_ID: clientId, GOOGLE_OAUTH_CLIENT_SECRET: clientSecret,
  WEB_SESSION_SECRET: "synthetic-session-secret", WEB_ALLOWED_DOMAINS: " EXAMPLE.TEST ",
};

let keys: Awaited<ReturnType<typeof generateKeyPair>>;
let jwk: Awaited<ReturnType<typeof exportJWK>>;

beforeAll(async () => {
  keys = await generateKeyPair("RS256", { extractable: true });
  jwk = { ...await exportJWK(keys.publicKey), kid: "synthetic", alg: "RS256" };
});

beforeEach(async () => {
  await reset();
  await applyD1Migrations(db.DB, db.DOC_MIGRATIONS);
  await applyD1Migrations(db.AUDIT, db.AUDIT_MIGRATIONS);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function request(path: string, init?: RequestInit, config = env) {
  return worker.fetch(new Request(new URL(path, origin), init), config);
}

function getCookie(response: Response, name: string) {
  return response.headers.getSetCookie().find(value => value.startsWith(name + "="))?.split(";")[0] ?? "";
}

async function start() {
  const response = await request("/auth/login");
  expect(response.status).toBe(302);
  return { response, login: getCookie(response, loginCookie), google: new URL(response.headers.get("Location")!) };
}

async function complete(overrides: JWTPayload = {}, config = env, state?: string, badSignature = false) {
  const flow = await start();
  const signingKey = badSignature ? (await generateKeyPair("RS256")).privateKey : keys.privateKey;
  const idToken = await new SignJWT({
    iss: "https://accounts.google.com", aud: clientId, exp: Math.floor(Date.now() / 1000) + 3600,
    nonce: flow.google.searchParams.get("nonce"), email, email_verified: true, hd: "example.test", ...overrides,
  }).setProtectedHeader({ alg: "RS256", kid: "synthetic" }).sign(signingKey);
  const outbound = vi.fn(async (url: string, init?: RequestInit) => {
    if (String(url) === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [jwk] });
    expect(url).toBe("https://oauth2.googleapis.com/token");
    const exchange = new Request(url, init);
    expect(exchange.method).toBe("POST");
    expect(exchange.redirect).toBe("manual");
    const params = new URLSearchParams(decode(await exchange.arrayBuffer()));
    expect(Object.fromEntries(params)).toMatchObject({
      grant_type: "authorization_code", client_id: clientId, client_secret: clientSecret,
      redirect_uri: origin + "/auth/callback", code: "synthetic-code",
    });
    const challenge = await crypto.subtle.digest("SHA-256", encode(params.get("code_verifier")!));
    expect(base64url.encode(new Uint8Array(challenge))).toBe(flow.google.searchParams.get("code_challenge"));
    return Response.json({ id_token: idToken });
  });
  vi.stubGlobal("fetch", outbound);
  const query = new URLSearchParams({ code: "synthetic-code", state: state ?? flow.google.searchParams.get("state")! });
  const response = await request("/auth/callback?" + query, { headers: { Cookie: flow.login } }, config);
  if (state === undefined) expect(outbound.mock.calls.some(([url]) => url === "https://oauth2.googleapis.com/token")).toBe(true);
  else expect(outbound).not.toHaveBeenCalled();
  return { response, cookie: getCookie(response, sessionCookie) };
}

function assertSecurity(response: Response) {
  expect(response.headers.get("Content-Security-Policy")).toContain("default-src 'none'");
  expect(response.headers.get("Content-Security-Policy")).not.toContain("unsafe-inline");
  expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(response.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(response.headers.get("X-Frame-Options")).toBe("DENY");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
}

test("disables all web routes until the settings are present and keeps MCP separate", async () => {
  for (const overrides of [
    { GOOGLE_OAUTH_CLIENT_ID: "" }, { GOOGLE_OAUTH_CLIENT_SECRET: "" },
    { WEB_SESSION_SECRET: "" }, { WEB_HOST: "" }, { WEB_ALLOWED_DOMAINS: " , " },
  ]) {
    for (const path of ["/", "/doc/x", "/auth/login", "/auth/callback", "/auth/logout", "/?theme=dark", "/assets/app.css"]) {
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
  const ping = (headers: Record<string, string>) => request("/mcp", {
    method: "POST", headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  }, disabled);
  expect((await ping({ Cookie: sessionCookie + "=synthetic" })).status).toBe(401);
  expect(await (await ping({ Authorization: "Bearer " + actor + "." + token })).json())
    .toEqual({ jsonrpc: "2.0", id: 1, result: {} });
});

test("checks the host before serving web routes and sends visitors to Google through the login route", async () => {
  expect((await request("https://worker.example.test/")).status).toBe(404);
  expect((await request("/", { headers: { Host: "worker.example.test" } })).status).toBe(404);
  expect((await request("http://" + host + "/")).status).toBe(404);
  for (const path of ["/?q=synthetic", "/?theme=dark", "/doc/x"]) {
    const response = await request(path);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/auth/login");
    expect(await response.text()).toBe("");
    assertSecurity(response);
  }
  const flow = await start();
  assertSecurity(flow.response);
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
  expect((await request("/", { headers: { Cookie: cookie + "x" } })).headers.get("Location")).toBe("/auth/login");
  expect((await request("/", { headers }, { ...env, WEB_ALLOWED_DOMAINS: "other.example.test" })).status).toBe(302);
  expect((await request("/auth/logout", { headers })).status).toBe(405);
  expect((await request("/auth/logout", { method: "POST", headers: { ...headers, Origin: "https://other.example.test" } })).status).toBe(403);
  const logout = await request("/auth/logout", { method: "POST", headers: { ...headers, Origin: origin } });
  expect(logout.status).toBe(200);
  expect(logout.headers.getSetCookie()).toContainEqual(expect.stringContaining(sessionCookie + "=; Max-Age=0"));
  vi.spyOn(Date, "now").mockReturnValue(claims.exp * 1000);
  expect((await request("/", { headers })).headers.get("Location")).toBe("/auth/login");
});

test("accepts explicitly allowed addresses without granting domain access", async () => {
  const config = { ...env, WEB_ALLOWED_EMAILS: " READER@EXAMPLE.TEST ", WEB_ALLOWED_DOMAINS: "" };
  const { response, cookie } = await complete({ hd: undefined }, config);
  expect(response.status).toBe(302);
  expect((await request("/", { headers: { Cookie: cookie } }, config)).status).toBe(200);
  expect((await request("/", { headers: { Cookie: cookie } })).headers.get("Location")).toBe("/auth/login");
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
  const dot = await request("/doc/?id=..", { headers });
  expect(dot.status).toBe(200);
  expect(await dot.text()).toContain("<h1>synthetic-..</h1>");
  await db.DB.prepare("UPDATE docs SET updated_at = '2026-01-02T17:05:00Z' WHERE doc_id = 'internal'").run();
  const doc = await request("/doc/internal?q=synthetic", { headers });
  expect(doc.status).toBe(200);
  assertSecurity(doc);
  const article = await doc.text();
  expect(article).toContain('href="/doc/internal?q=synthetic" aria-current="page"');
  expect(article).toContain('value="synthetic"');
  expect(article).toContain("<dt>種類</dt><dd>メモ</dd>");
  expect(article).toContain("<dt>公開範囲</dt><dd>内部向け</dd>");
  expect(article).toContain('<time datetime="2026-01-02T17:05:00Z">2026/01/03 2:05</time>');
  expect(article).toContain("<h2>Heading</h2>");
  expect(article).toContain("&lt;script&gt;");
  expect(article).not.toContain("<script>");
  expect(article).not.toContain("<img");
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
    { actor_id: "web:" + email, operation: "read", status: "ok", result_count: 1 },
    { actor_id: "web:" + email, operation: "read", status: "ok", result_count: 1 },
    { actor_id: "web:" + email, operation: "search", status: "ok", result_count: 3 },
    { actor_id: "web:" + email, operation: "search", status: "ok", result_count: 3 },
  ]);
});


test("uses the theme cookie and applies the preference without JavaScript", async () => {
  const { cookie } = await complete();
  for (const [preference, expected] of [["", "light"], ["dark", "dark"], ["hc", "hc"], ['bad"value', "light"]]) {
    const response = await request("/", { headers: { Cookie: cookie + "; karte_theme=" + preference } });
    assertSecurity(response);
    const html = await response.text();
    expect(html).toContain(`data-theme="${expected}"`);
    const labels = { light: "明るい", dark: "暗い", hc: "コントラスト強" };
    for (const [value, label] of Object.entries(labels)) {
      expect(html).toContain(`<option value="${value}"${value === expected ? " selected" : ""}>${label}</option>`);
    }
    expect(html).not.toContain("<script");
  }

  const changed = await request("/doc/?id=..&q=synthetic&theme=hc", { headers: { Cookie: cookie } });
  expect(changed.status).toBe(302);
  expect(changed.headers.get("Location")).toBe("/doc/?id=..&q=synthetic");
  expect(changed.headers.getSetCookie()).toEqual([
    "karte_theme=hc; Max-Age=31536000; Path=/; HttpOnly; Secure; SameSite=Lax",
  ]);

  const headers = { Cookie: cookie + "; karte_theme=hc", Origin: origin };
  const logout = await request("/auth/logout", { method: "POST", headers });
  const failed = await request("/auth/callback", { headers: { Cookie: "karte_theme=dark" } });
  const unavailable = await request("/", { headers }, { ...env, DB: {} as D1Database });
  expect(unavailable.status).toBe(500);
  expect(await unavailable.text()).toContain('data-theme="hc"');
  expect(failed.status).toBe(403);
  expect(await failed.text()).toContain('data-theme="dark"');
  expect(await logout.text()).toContain('data-theme="hc"');
  expect(logout.headers.getSetCookie().every(value => !value.startsWith("karte_theme="))).toBe(true);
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

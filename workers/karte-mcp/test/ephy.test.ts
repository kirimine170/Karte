import { expect, test } from "vitest";
import { personalCreate } from "../src/personal";
import { sha256, type Env } from "../src/shared";
import { assertSecurity, complete, db, email, env, getCookie, origin, request } from "./web-fixtures";

const handle = "my-notes";
const home = `/@${handle}`;
const path = home + "/ephy";
const unlink = path + "/unlink";
const mcp = home + "/mcp";
const flashName = "__Host-karte_ephy_unlinked_" + handle;
const unlinked = '<p class="save-notice" role="status">ephy との連携を解除しました．</p>';
const ask = "ephy にお願いする";
const linkForm = { ephy_email: email };

function browser(cookie: string, config: Env = env) {
  return {
    get: (target: string, cookies = cookie) => request(target, { headers: { Cookie: cookies } }, config),
    post: (target: string, values: Record<string, string> | URLSearchParams = {}, source = origin) => request(target, {
      method: "POST", headers: { Cookie: cookie, Origin: source }, body: new URLSearchParams(values),
    }, config),
  };
}

async function registered(config = env, address = email, id = handle, hd: string | null = "example.test") {
  const { cookie } = await complete({ email: address, hd }, config);
  const client = browser(cookie, config);
  expect((await client.post("/onboarding", { handle: id })).status).toBe(303);
  return { ...client, cookie };
}

async function rpc(token: string, target = mcp, config: Env = env) {
  return request(target, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  }, config);
}

async function tokenFrom(response: Response) {
  expect(response.status).toBe(200);
  const match = /id="ephy-token" rows="2" readonly>(kme_[\w-]{43})<\/textarea>/.exec(await response.text());
  expect(match).not.toBeNull();
  return match![1];
}

async function links() {
  return (await db.DB.prepare("SELECT * FROM ephy_links ORDER BY created_at, id").all<{
    id: string; owner_handle: string; owner_email: string; ephy_email: string; token_hash: string;
    token_prefix: string; created_at: string; last_used_at: string | null; revoked_at: string | null;
  }>()).results;
}

test("confirms the normalized email and shows the full ephy token only in the successful POST", async () => {
  const client = await registered(env, email.toUpperCase());
  const connect = await (await client.get(home + "/connect")).text();
  expect(connect).toContain(`<a href="${path}">ephy と連携する（同一メールアドレスで確認）</a>`);
  const confirmation = await (await client.get(path + "?" + new URLSearchParams({ ephy_email: email.toUpperCase() }))).text();
  expect(confirmation).toContain(`同じメールアドレス（${email}）で ephy と Karte Personal（${home}）を連携しますか？`);
  expect(confirmation).toContain('<button class="button primary">同じメールアドレスで連携する</button>');
  expect(confirmation).toContain(`<input type="hidden" name="ephy_email" value="${email}">`);
  expect(await links()).toEqual([]);

  const response = await client.post(path, { ephy_email: email.toUpperCase() });
  assertSecurity(response);
  expect(response.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
  expect(response.headers.has("Location")).toBe(false);
  const html = await response.clone().text();
  const token = await tokenFrom(response);
  expect(html.split(token)).toHaveLength(2);
  expect(html).toContain("画面を閉じると再表示できません．");
  expect(html).toContain('data-copy="ephy-token"');
  expect(html.match(/<script\b[^>]*>[\s\S]*?<\/script>/g)).toEqual([
    '<script src="/assets/theme.js" defer></script>', '<script src="/assets/guide.js" defer></script>',
  ]);
  const saved = await links();
  expect(saved).toHaveLength(1);
  expect(saved[0]).toMatchObject({
    owner_handle: handle, owner_email: email, ephy_email: email, token_hash: await sha256(token),
    token_prefix: token.slice(0, 10), last_used_at: null, revoked_at: null,
  });
  expect(JSON.stringify(saved)).not.toContain(token);

  await db.DB.prepare("UPDATE ephy_links SET created_at = ?").bind("2026-01-02T17:05:00Z").run();
  for (const result of [await client.get(path), await client.post(path, { ephy_email: email })]) {
    expect(result.status).toBe(200);
    const current = await result.text();
    expect(current).toContain("連携中");
    expect(current).toContain(email);
    expect(current).toContain('<time datetime="2026-01-02T17:05:00Z">2026/01/03 2:05</time>');
    expect(current).toContain("未使用");
    expect(current).toContain(token.slice(0, 10) + "…");
    expect(current).not.toContain(token);
    expect(current).not.toContain('data-copy="ephy-token"');
  }
  expect(await links()).toHaveLength(1);
});

test("rejects mismatched and ambiguous emails on GET and POST and escapes displayed values", async () => {
  const address = '"><svg/onload=alert(1)>@example.test';
  const input = 'https://foreign.test/?q=<img/src=x>&"';
  const client = await registered(env, address);
  const confirmation = await (await client.get(path)).text();
  expect(confirmation).toContain('value="&quot;&gt;&lt;svg/onload=alert(1)&gt;@example.test"');
  expect(confirmation).not.toContain("<svg/onload");

  const mismatch = path + "?" + new URLSearchParams({ ephy_email: input });
  const duplicate = new URLSearchParams([["ephy_email", address], ["ephy_email", address]]);
  for (const response of [await client.get(mismatch), await client.post(path, { ephy_email: input }),
    await client.post(mismatch, { ephy_email: address })]) {
    expect(response.status).toBe(400);
    expect(response.headers.has("Location")).toBe(false);
    const html = await response.text();
    expect(html).toContain('<p role="alert"');
    expect(html).toContain("と一致しません．");
    expect(html).toContain("https://foreign.test/?q=&lt;img/src=x&gt;&amp;&quot;");
    expect(html).toContain("&quot;&gt;&lt;svg/onload=alert(1)&gt;@example.test");
    expect(html).not.toContain("<img/src=x>");
    expect(html).not.toContain("同じメールアドレスで連携する</button>");
  }
  for (const response of [await client.get(path + "?" + duplicate), await client.post(path + "?" + duplicate, { ephy_email: address }),
    await client.post(path, duplicate), await client.post(path, { ephy_email: "" }), await client.post(path),
    await client.post(path + "?" + new URLSearchParams({ ephy_email: address }))]) {
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('<p role="alert"');
  }
  expect(await links()).toEqual([]);
});

test("requires login, the owner's handle, and a same-origin POST", async () => {
  const client = await registered();
  await registered(env, "other@example.test", "other");
  for (const target of [path, unlink]) {
    for (const response of [await client.get(target, ""), await browser("").post(target)]) {
      expect(response.status).toBe(302);
      expect(response.headers.get("Location")).toBe("/auth/login?next=" + encodeURIComponent(target));
    }
    const foreign = target.replace(home, "/@other");
    for (const response of [await client.get(foreign), await client.post(foreign)]) {
      expect(response.status).toBe(404);
      expect(await response.text()).toContain("ページが見つかりません");
    }
  }
  expect((await client.post(path, { ephy_email: email }, "https://foreign.test")).status).toBe(403);
  expect(await links()).toEqual([]);
});

test("limits ephy page methods without creating or revoking a link", async () => {
  const client = await registered();
  async function check(target: string) {
    const headers = { Cookie: client.cookie, Origin: origin };
    for (const method of ["HEAD", "PUT", "DELETE", "OPTIONS"]) {
      const response = await request(target, { method, headers });
      expect(response.status).toBe(405);
      expect(response.headers.get("Allow")).toBe("GET, POST");
      expect(response.headers.has("Set-Cookie")).toBe(false);
      expect(response.body).toBeNull();
    }
  }
  await check(path);
  expect(await links()).toEqual([]);
  await tokenFrom(await client.post(path, linkForm));
  await check(unlink);
  expect((await links())[0].revoked_at).toBeNull();
});

test("authorizes only the matching personal MCP and revokes the token after the confirmation POST", async () => {
  const client = await registered();
  await registered(env, "other@example.test", "other");
  const token = await tokenFrom(await client.post(path, linkForm));
  const oauth = { ...env, MCP_OAUTH: "on", MCP_OAUTH_ALLOWED_EMAILS: email };
  for (const target of ["/@other/mcp", "/mcp"]) expect((await rpc(token, target, oauth)).status).toBe(401);
  expect((await links())[0].last_used_at).toBeNull();

  const confirmed = await client.get(unlink);
  expect(confirmed.status).toBe(200);
  const html = await confirmed.text();
  const [link] = await links();
  expect(html).toContain('<button class="button danger">連携を解除する</button>');
  expect(html).toContain(`href="${path}">やめる</a>`);
  expect(html).toContain(`name="id" value="${link.id}"`);
  expect(link.revoked_at).toBeNull();

  const accepted = await rpc(token, mcp, oauth);
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
  const used = (await links())[0].last_used_at;
  expect(used).not.toBeNull();
  expect(await (await client.get(path)).text()).toContain(`datetime="${used}"`);
  expect((await client.post(unlink, { id: link.id }, "https://foreign.test")).status).toBe(403);

  const result = await client.post(unlink, { id: link.id });
  expect(result.status).toBe(303);
  expect(result.headers.get("Location")).toBe(path);
  expect((await rpc(token, mcp, oauth)).status).toBe(401);
  expect((await links())[0]).toMatchObject({ revoked_at: expect.any(String), last_used_at: used });
  expect((await client.get(unlink)).status).toBe(404);

  const flash = getCookie(result, flashName);
  expect(flash).toBe(flashName + "=1");
  expect(result.headers.getSetCookie()).toEqual([`${flash}; Max-Age=60; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  const next = await client.get(path, `${client.cookie}; ${flash}`);
  expect(await next.text()).toContain(unlinked);
  expect(next.headers.getSetCookie()).toEqual([`${flashName}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Lax`]);
  expect(await (await client.get(path)).text()).not.toContain(unlinked);

  const replacement = await tokenFrom(await client.post(path, linkForm));
  expect(replacement).not.toBe(token);
  expect((await client.post(unlink, { id: link.id })).status).toBe(404);
  expect((await rpc(replacement)).status).toBe(200);
  expect((await rpc(token)).status).toBe(401);
});

test("rejects ephy authentication when the link was revoked before the request body finished", async () => {
  const client = await registered();
  const token = await tokenFrom(await client.post(path, linkForm));
  const [link] = await links();
  const body = new ReadableStream({
    async pull(controller) {
      expect((await client.post(unlink, { id: link.id })).status).toBe(303);
      controller.enqueue(new TextEncoder().encode(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" })));
      controller.close();
    },
  }, { highWaterMark: 0 });
  const response = await request(mcp, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body,
  });
  expect(response.status).toBe(401);
  expect((await links())[0]).toMatchObject({ revoked_at: expect.any(String), last_used_at: null });
});

test("checks the current allowlist, verified hosted domain, and current Karte email at authentication", async () => {
  const individual = { ...env, WEB_ALLOWED_DOMAINS: "", PERSONAL_ALLOWED_EMAILS: email };
  const client = await registered(individual, email, handle, null);
  const token = await tokenFrom(await client.post(path, linkForm));
  expect((await rpc(token, mcp, individual)).status).toBe(200);
  expect((await rpc(token)).status).toBe(401);
  await db.DB.prepare("UPDATE personal_users SET email = ? WHERE handle = ?").bind("changed@example.test", handle).run();
  expect((await rpc(token, mcp, individual)).status).toBe(401);
  expect((await rpc(token, mcp, { ...env, PERSONAL_OPEN_SIGNUP: "on" })).status).toBe(401);

  const enabled = { ...env, EPHY_ORIGIN: "https://ephy.example.test" };
  const { cookie } = await complete({ email: "changed@example.test" }, enabled);
  const current = browser(cookie, enabled);
  const html = await (await current.get(path)).text();
  expect(html).toContain("連携を利用できません");
  expect(html).not.toContain(ask);
  expect((await current.post(path, linkForm)).status).toBe(400);
  expect((await current.post(unlink, { id: (await links())[0].id })).status).toBe(303);
});

test("enforces one active link during simultaneous requests and in the database", async () => {
  const client = await registered();
  const responses = await Promise.all(Array.from({ length: 4 }, () => client.post(path, linkForm)));
  expect(responses.map(response => response.status)).toEqual([200, 200, 200, 200]);
  const pages = await Promise.all(responses.map(response => response.text()));
  expect(pages.filter(html => html.includes('id="ephy-token"'))).toHaveLength(1);
  expect(pages.every(html => html.includes("連携中"))).toBe(true);
  expect(await links()).toHaveLength(1);
  await expect(db.DB.prepare(`INSERT INTO ephy_links (id, owner_handle, owner_email, ephy_email, token_hash, token_prefix, created_at)
    SELECT 'duplicate', owner_handle, owner_email, ephy_email, 'different-hash', 'kme_other', created_at FROM ephy_links`).run())
    .rejects.toThrow("UNIQUE constraint failed: ephy_links.owner_handle");
});

test("offers the configured ephy link only for an active link, including on personal note pages", async () => {
  const client = await registered();
  const enabled = { ...env, EPHY_ORIGIN: "https://ephy.example.test" };
  const getEnabled = browser(client.cookie, enabled).get;
  const id = await personalCreate(db.DB, handle, { title: "My note & more", body: "Text" });
  const note = `${home}/doc/${id}`;
  const askHref = (prompt?: string) => {
    const url = new URL("https://ephy.example.test/");
    url.searchParams.set("from", "karte");
    if (prompt) url.searchParams.set("prompt", prompt);
    return url.href.replace(/&/g, "&amp;");
  };
  const noteAsk = `<p class="ephy-ask"><a href="${askHref(`Karte Personal のノート「My note & more」（${origin}${note}）について相談したいです．`)}" rel="noreferrer">${ask}</a></p>`;
  const original = await (await client.get(note)).text();
  for (const value of [undefined, "", enabled.EPHY_ORIGIN]) {
    expect(await (await browser(client.cookie, { ...env, EPHY_ORIGIN: value }).get(path)).text()).not.toContain(ask);
    expect(await (await browser(client.cookie, { ...env, EPHY_ORIGIN: value }).get(note)).text()).toBe(original);
  }
  await tokenFrom(await client.post(path, linkForm));
  expect(await (await getEnabled(path + "?ephy_origin=https://foreign.test/")).text())
    .toContain(`href="${askHref()}" rel="noreferrer">` + ask);
  const linkedNote = await (await getEnabled(note)).text();
  expect(linkedNote).toContain(noteAsk);
  expect(linkedNote.indexOf(noteAsk)).toBeGreaterThan(linkedNote.indexOf("/delete"));
  expect(linkedNote.indexOf(noteAsk)).toBeLessThan(linkedNote.indexOf("<article>"));
  for (const other of [note + "/edit", home + "/new", home]) {
    expect(await (await getEnabled(other)).text()).not.toContain(ask);
  }
  for (const value of [undefined, "", "http://ephy.example.test", "https://ephy.example.test/path", "https://ephy.example.test/../",
    "https://ephy.example.test?", "https://ephy.example.test#", "https://user:pass@ephy.example.test", "https://@ephy.example.test",
    "https://ephy.example.test\\\\", "https://ephy.example.test\\n", "https://ephy.example.test\\u0000", "https://"]) {
    const get = browser(client.cookie, { ...env, EPHY_ORIGIN: value }).get;
    expect(await (await get(path)).text()).not.toContain(ask);
    expect(await (await get(note)).text()).toBe(original);
  }
  await client.post(unlink, { id: (await links())[0].id });
  expect(await (await getEnabled(path)).text()).not.toContain(ask);
  expect(await (await getEnabled(note)).text()).toBe(original);
});

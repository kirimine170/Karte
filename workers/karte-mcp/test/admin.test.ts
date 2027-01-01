import { expect, test } from "vitest";
import type { Env } from "../src/shared";
import { safeNext } from "../src/web/auth";
import { assertSecurity, complete, db, env, host, request } from "./web-fixtures";

const owner = "shizuku.kirimine@hacksick.com";
const reader = "kirimine170@gmail.com";
const guest = "guest@example.test";
const adminLink = /<a href="\/admin"(?: aria-current="page")?>管理<\/a>/;
const config = {
  ...env, ADMIN_EMAILS: ` other@example.test , ${owner.toUpperCase()} `,
  WEB_ALLOWED_EMAILS: `${owner},${reader}`, PERSONAL_OPEN_SIGNUP: "on",
};
const created = "2026-01-02T17:00:00.000Z";
const latest = "2026-01-03T18:12:00.000Z";

async function register(email: string, handle: string, at = created) {
  await db.DB.prepare("INSERT INTO personal_users VALUES (?1, ?2, ?3, ?3)").bind(email, handle, at).run();
}

function browse(cookie: string, path: string, settings: Env = config, method = "GET") {
  return request(path, { method, headers: { Cookie: cookie } }, settings);
}

async function expectHidden(cookie = "", settings: Env = config) {
  for (const method of ["GET", "POST"]) {
    const hidden = await browse(cookie, "/admin", settings, method);
    const unknown = await browse(cookie, "/no-such-page", settings, method);
    expect(hidden.status).toBe(404);
    expect(hidden.status).toBe(unknown.status);
    expect([...hidden.headers]).toEqual([...unknown.headers]);
    const html = await hidden.text();
    expect(html).toBe(await unknown.text());
    if (method === "GET" && settings.BETA_HOST !== "other.example.test") {
      expect(html).toContain("<h1>ページが見つかりません</h1>");
      if (!cookie) expect(html).toContain('class="button primary" href="/onboarding">個人 ID を登録</a>');
      expect(html).toContain('href="/guide">接続ガイド');
      expect(html).not.toMatch(adminLink);
    }
  }
}

test("hides the admin page and link from visitors, shared readers and open signup users", async () => {
  await expectHidden();
  await expectHidden("", { ...config, BETA_HOST: host });
  await expectHidden("", { ...config, BETA_HOST: "other.example.test" });
  expect(await (await request("/guide", undefined, config)).text()).not.toMatch(adminLink);

  for (const [email, handle, home] of [[reader, "reader", "/"], [guest, "guest", "/@guest"]]) {
    await register(email, handle);
    const { cookie } = await complete({ email, hd: undefined }, config);
    expect(cookie).not.toBe("");
    await expectHidden(cookie);
    for (const path of [home, "/guide", "/connect", `/@${handle}/connect`]) {
      const response = await browse(cookie, path);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toMatch(adminLink);
    }
  }
});

test("gives the same HEAD response for hidden personal and admin pages and unknown paths", async () => {
  await register(reader, "reader");
  await register(owner, "owner");
  const { cookie } = await complete({ email: reader, hd: undefined }, config);
  for (const accept of ["text/html", "application/json", undefined]) {
    const headers = new Headers({ Cookie: cookie });
    if (accept) headers.set("Accept", accept);
    const head = (path: string) => request(path, { method: "HEAD", headers }, config);
    const unknown = await head("/no-such-page");
    expect(unknown.status).toBe(404);
    const body = await unknown.text();
    for (const path of ["/admin", "/@owner", "/@unknown", "/@owner/doc/note", "/@unknown/doc/note"]) {
      const hidden = await head(path);
      expect(hidden.status).toBe(404);
      expect([...hidden.headers]).toEqual([...unknown.headers]);
      expect(await hidden.text()).toBe(body);
    }
    const own = await head("/@reader");
    expect(own.status).toBe(405);
    expect(own.headers.get("Allow")).toBe("GET, POST");
  }
  for (const path of ["/@owner", "/@unknown"]) {
    const visitor = await request(path, { headers: { Accept: "text/html" } }, config);
    expect(visitor.status).toBe(302);
    expect(visitor.headers.get("Location")).toBe("/auth/login?next=" + encodeURIComponent(path));
  }
});

test("shows only counts and metadata to the owner and filters literal search terms", async () => {
  await register(owner, "owner");
  await register("a%_!@example.test", "second", latest);
  await register("ordinary@example.test", "ordinary");
  await db.DB.batch([
    db.DB.prepare(`INSERT INTO personal_docs VALUES
      ('second', 'note', 'PrivateTitle', 'PrivateBody', 'privatetitle', 'privatebody', ?1, ?1),
      ('second', 'note2', 'AnotherTitle', 'AnotherBody', 'anothertitle', 'anotherbody', ?1, ?1)`).bind(created),
    db.DB.prepare(`INSERT INTO personal_mcp_tokens VALUES
      ('active', 'second', 'a%_!@example.test', 0, 'Key', 'PrivateHash', 'PrivatePrefix', ?1, ?1, NULL),
      ('revoked', 'second', 'a%_!@example.test', 0, 'Old key', 'OldHash', 'OldPrefix', ?1, ?2, ?2)`).bind(created, latest),
    db.DB.prepare(`INSERT INTO docs
      (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256, md5, size, body,
       title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation) VALUES
      ('shared', 'content/shared.md', 'shared', 'Shared', 'example', 'note', 'internal', '[]', ?1,
       '', '', 0, '', 'shared', '[]', '[]', 'example', 'note', ?1, 0)`).bind(created),
    db.DB.prepare("INSERT INTO config VALUES ('sync_health', ?)").bind(JSON.stringify({
      lastSyncAt: created, ok: false, reason: "PrivateSyncError",
    })),
  ]);

  expect(safeNext("/admin")).toBe("/admin");
  const login = await complete({ email: owner.toUpperCase(), hd: undefined }, config, undefined, false, "/admin");
  expect(login.response.headers.get("Location")).toBe("/admin");
  const { cookie } = login;
  const response = await browse(cookie, "/admin");
  expect(response.status).toBe(200);
  assertSecurity(response);
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect((await browse(cookie, "/admin", { ...config, BETA_HOST: host })).status).toBe(200);
  await expectHidden(cookie, { ...config, BETA_HOST: "other.example.test" });
  const html = await response.text();
  for (const value of ["<dt>登録済み ID（上限 100）</dt><dd>3</dd>", "<dt>個人ノート</dt><dd>2</dd>", "<dt>有効な個人 AI キー</dt><dd>1</dd>",
    "<dt>共有文書</dt><dd>1</dd>", "オープン登録", "エラー", "2026/01/03 2:00", "2026/01/04 3:12",
    "最終同期（日本時間）", "登録日時（日本時間）", "キーの最終利用（日本時間）",
    "<td>2</td><td>1</td>", "a%_!@example.test", "@owner", "@second", "3 件"]) {
    expect(html).toContain(value);
  }
  expect(html.indexOf('scope="row">@second')).toBeLessThan(html.indexOf('scope="row">@owner'));
  expect(html).not.toContain("検索をクリア");
  for (const secret of ["PrivateTitle", "PrivateBody", "PrivateHash", "PrivatePrefix", "PrivateSyncError"]) {
    expect(html).not.toContain(secret);
  }
  const menu = [
    ["/@owner", "Karte Personal"], ["/@owner/connect", "AI 接続キー"], ["/guide", "接続ガイド"],
    ["/", "Karte Team"], ["/admin", "管理"], ["/about", "Karte について"],
  ];
  for (const [path, current] of [
    ["/", "Karte Team"], ["/doc/shared", "Karte Team"], ["/@owner", "Karte Personal"], ["/@owner/new", "Karte Personal"],
    ["/@owner/connect", "AI 接続キー"], ["/guide", "接続ガイド"], ["/connect", "接続ガイド"], ["/admin", "管理"],
  ]) {
    const html = await (await browse(cookie, path)).text();
    const links = html.match(/<div class="nav-links">([\s\S]*?)<\/div>/)?.[1];
    expect(links?.trim().split("\n").filter(Boolean)).toEqual(menu.map(([href, label]) =>
      `<a href="${href}"${current === label ? ' aria-current="page"' : ""}>${label}</a>`));
  }
  expect((await browse(cookie, "/admin", config, "POST")).status).toBe(405);

  for (const q of ["%", "_", "!", "SECOND", "a%_!@"]) {
    const filtered = await (await browse(cookie, "/admin?" + new URLSearchParams({ q }))).text();
    expect(filtered).toContain("検索結果 1 件");
    expect(filtered).toContain('href="/admin">検索をクリア</a>');
    expect(filtered).toContain("@second");
    expect(filtered).not.toContain('scope="row">@ordinary');
    expect(filtered).not.toContain('scope="row">@owner');
  }

  const payload = '"><script>alert(1)</script>';
  const empty = await (await browse(cookie, "/admin?" + new URLSearchParams({ q: payload }))).text();
  expect(empty).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(empty).not.toContain(payload);
  expect(empty).not.toContain("0 件");
  expect(empty).toContain("該当するユーザーはいません．");
  expect(empty).toContain('href="/admin">検索をクリア</a>');
});

test("keeps only the bounded search in the theme form", async () => {
  const { cookie } = await complete({ email: owner, hd: undefined }, config);
  const bounded = "search term ".repeat(17).slice(0, 200);
  const long = bounded + "extra";
  const query = new URLSearchParams({ q: long, extra: "discard" });
  const html = await (await browse(cookie, "/admin?" + query)).text();
  expect(html).not.toContain(long);
  expect(html).not.toContain(new URLSearchParams({ q: long }).toString());
  expect(html).toContain(`name="next" value="/admin?${new URLSearchParams({ q: bounded })}"`);
  const blank = await (await browse(cookie, "/admin?q=+&extra=discard")).text();
  expect(blank).toContain('name="next" value="/admin"');
});

test("hides admin when the owner's web access is removed", async () => {
  await register(owner, "owner");
  const { cookie } = await complete({ email: owner, hd: undefined }, config);
  expect((await browse(cookie, "/admin")).status).toBe(200);

  const settings = {
    ...config, PERSONAL_OPEN_SIGNUP: "off",
    WEB_ALLOWED_EMAILS: reader, WEB_ALLOWED_DOMAINS: "", PERSONAL_ALLOWED_EMAILS: "",
  };
  await expectHidden(cookie, settings);
  for (const path of ["/", "/guide", "/connect", "/@owner", "/@owner/connect"]) {
    expect(await (await browse(cookie, path, settings)).text()).not.toMatch(adminLink);
  }
});

test("requires an exact allowlist entry and a valid session", async () => {
  const { cookie } = await complete({ email: owner, hd: undefined }, config);
  for (const ADMIN_EMAILS of ["", undefined, "hacksick.com", owner + ".example", "x" + owner]) {
    const settings = { ...config, ADMIN_EMAILS };
    await expectHidden(cookie, settings);
    expect(await (await browse(cookie, "/", settings)).text()).not.toContain(adminLink);
  }
  await expectHidden(cookie + "!");
  const html = await (await browse(cookie, "/admin", { ...config, PERSONAL_OPEN_SIGNUP: "off" })).text();
  expect(html).toContain("招待制");
  expect(html).toContain("不明");
});

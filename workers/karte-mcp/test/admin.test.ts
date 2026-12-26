import { expect, test } from "vitest";
import type { Env } from "../src/shared";
import { safeNext } from "../src/web/auth";
import { assertSecurity, complete, db, env, host, request } from "./web-fixtures";

const owner = "shizuku.kirimine@hacksick.com";
const reader = "kirimine170@gmail.com";
const guest = "guest@example.test";
const adminLink = '<a href="/admin">管理</a>';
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
    expect(await hidden.text()).toBe(await unknown.text());
  }
}

test("hides the admin page and link from visitors, shared readers and open signup users", async () => {
  await expectHidden();
  await expectHidden("", { ...config, BETA_HOST: host });
  await expectHidden("", { ...config, BETA_HOST: "other.example.test" });
  expect(await (await request("/guide", undefined, config)).text()).not.toContain(adminLink);

  for (const [email, handle, home] of [[reader, "reader", "/"], [guest, "guest", "/@guest"]]) {
    await register(email, handle);
    const { cookie } = await complete({ email, hd: undefined }, config);
    expect(cookie).not.toBe("");
    await expectHidden(cookie);
    for (const path of [home, "/guide", "/connect", `/@${handle}/connect`]) {
      const response = await browse(cookie, path);
      expect(response.status).toBe(200);
      expect(await response.text()).not.toContain(adminLink);
    }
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
  for (const value of ["3 / 100", "<dt>個人ノート</dt><dd>2</dd>", "<dt>有効な個人 AI キー</dt><dd>1</dd>",
    "<dt>共有文書</dt><dd>1</dd>", "オープン登録", "エラー", "2026/01/03 2:00", "2026/01/04 3:12",
    "<td>2</td><td>1</td>", "a%_!@example.test", "@owner", "@second", "3 件", adminLink]) {
    expect(html).toContain(value);
  }
  expect(html.indexOf("@second")).toBeLessThan(html.indexOf("@owner"));
  for (const secret of ["PrivateTitle", "PrivateBody", "PrivateHash", "PrivatePrefix", "PrivateSyncError"]) {
    expect(html).not.toContain(secret);
  }
  for (const path of ["/", "/@owner", "/@owner/connect", "/guide", "/connect", "/doc/shared"]) {
    expect(await (await browse(cookie, path)).text()).toContain(adminLink);
  }
  expect((await browse(cookie, "/admin", config, "POST")).status).toBe(405);

  for (const q of ["%", "_", "!", "SECOND", "a%_!@"]) {
    const filtered = await (await browse(cookie, "/admin?" + new URLSearchParams({ q }))).text();
    expect(filtered).toContain("1 件");
    expect(filtered).toContain("@second");
    expect(filtered).not.toContain("@ordinary");
    expect(filtered).not.toContain("@owner");
  }

  const payload = '"><script>alert(1)</script>';
  const empty = await (await browse(cookie, "/admin?" + new URLSearchParams({ q: payload }))).text();
  expect(empty).toContain("&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;");
  expect(empty).not.toContain(payload);
  expect(empty).toContain("0 件");
  expect(empty).toContain("該当するユーザーはいません．");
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
    expect(await (await browse(cookie, path, settings)).text()).not.toContain(adminLink);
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

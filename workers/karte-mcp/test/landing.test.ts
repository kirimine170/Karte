import { expect, test } from "vitest";
import { assertSecurity, complete, email, env, host, origin, request } from "./web-fixtures";

const personal = { ...env, WEB_ALLOWED_DOMAINS: "", PERSONAL_ALLOWED_EMAILS: email };

test("shows the introduction to signed-out visitors and links to login, downloads and policies", async () => {
  const response = await request("/");
  expect(response.status).toBe(200);
  assertSecurity(response);
  const html = await response.text();
  expect(html).toContain('<div class="landing">');
  for (const link of [
    "/auth/login", "/guide",
    "https://github.com/kirimine170/Karte/releases/download/latest-main-successful-build/Karte-windows-amd64.zip",
    "https://hacksick.com/karte/privacy/", "https://hacksick.com/karte/terms/",
    "https://hacksick.com/", "mailto:info@hacksick.com",
  ]) expect(html).toContain(`href="${link}"`);
  expect(html).toContain('href="/assets/landing.css"');
  const cards = html.match(/<article class="lp-card">[\s\S]*?<\/article>/g) ?? [];
  const team = cards.find(card => card.includes("Karte Team"));
  expect(team).toContain('Karte Team <span class="lp-badge">β テスト中</span>');
  expect(team).toContain("チームで資料を共有して，一緒に読み書きできます．");
  expect(team).not.toMatch(/HackSick|Google Drive/);
  expect(html).toContain("ephy（HackSick が開発している AI エージェント，まだ一般公開前）と Karte Personal を連携すると");
  expect(html).toContain('運営：<a href="https://hacksick.com/">HackSick</a>');
  expect(html).not.toContain("① 接続先を確認する");

  const css = await request("/assets/landing.css");
  expect(css.status).toBe(200);
  expect(css.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
  assertSecurity(css);
  expect((await request("/assets/landing.css", { method: "POST" })).status).toBe(403);

  for (const path of ["/guide", "/connect"]) {
    const guide = await request(path);
    expect(guide.status).toBe(200);
    const body = await guide.text();
    expect(body).toContain("<title>Karte Personal | AI 接続ガイド</title>");
    expect(body).not.toContain('<div class="landing">');
    expect(body).not.toContain('/assets/landing.css');
  }
});

test.each(["light", "dark", "hc", "system"])("keeps the selected %s theme on the introduction", async theme => {
  const html = await (await request("/", { headers: { Cookie: `karte_theme_choice=${theme}` } })).text();
  if (theme === "system") expect(html).toContain('<html lang="ja">');
  else expect(html).toContain(`<html lang="ja" data-theme="${theme}">`);
  expect(html).toContain(`<option value="${theme}" selected>`);
  expect(html).toContain('<input type="hidden" name="next" value="/">');
});

test("keeps the previous home page for signed-in team and personal users", async () => {
  const team = await complete();
  const teamHome = await request("/", { headers: { Cookie: team.cookie } });
  expect(teamHome.status).toBe(200);
  const teamHtml = await teamHome.text();
  expect(teamHtml).toContain("Karte Team");
  expect(teamHtml).not.toContain('<div class="landing">');

  const user = await complete({}, personal);
  const headers = { Cookie: user.cookie };
  const unregistered = await request("/", { headers }, personal);
  expect(unregistered.status).toBe(302);
  expect(unregistered.headers.get("Location")).toBe("/onboarding");

  const registered = await request("/onboarding", { method: "POST", headers: { ...headers, Origin: origin }, body: new URLSearchParams({ handle: "owner" }) }, personal);
  expect(registered.status).toBe(303);
  const home = await request("/", { headers }, personal);
  expect(home.status).toBe(302);
  expect(home.headers.get("Location")).toBe("/@owner");
  const guide = await request("/guide", { headers }, personal);
  expect(guide.status).toBe(200);
  expect(await guide.text()).toContain(origin + "/@owner/mcp");
});

test("shows the introduction for invalid sessions and preserves the guide on team beta hosts", async () => {
  const invalid = await request("/", { headers: { Cookie: "__Host-karte_session=invalid" } });
  expect(await invalid.text()).toContain('<div class="landing">');
  const beta = await request("/", undefined, { ...env, BETA_HOST: host });
  expect(beta.status).toBe(200);
  expect(await beta.text()).toContain("<title>Karte Personal | AI 接続ガイド</title>");
});

test("shows the introduction at /about to signed-out visitors", async () => {
  const about = await request("/about");
  expect(about.status).toBe(200);
  assertSecurity(about);
  const html = await about.text();
  const home = await (await request("/")).text();
  expect(html.split('<div class="landing">')[1]).toBe(home.split('<div class="landing">')[1]);
  expect(html).toContain('<input type="hidden" name="next" value="/about">');
  expect(html).not.toContain('href="/about">Karte について</a>');

  const theme = await request("/theme", {
    method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ theme: "dark", next: "/about" }),
  });
  expect(theme.status).toBe(303);
  expect(theme.headers.get("Location")).toBe("/about");
  expect((await request("/about", { method: "POST" })).status).toBe(403);

  const otherHost = await request("https://worker.example.test/about");
  expect(otherHost.status).toBe(404);
});

test.each([
  { kind: "team", shared: true, register: false, href: "/", label: "Karte Team を開く" },
  { kind: "registered team", shared: true, register: true, href: "/", label: "Karte Team を開く" },
  { kind: "personal", shared: false, register: true, href: "/@owner", label: "自分の Karte を開く" },
  { kind: "unregistered personal", shared: false, register: false, href: "/onboarding", label: "個人 ID を登録する" },
])("links the $kind user to their Karte from /about", async ({ shared, register, href, label }) => {
  const config = shared ? env : personal;
  const { cookie } = await complete({}, config);
  const headers = { Cookie: cookie };
  if (register) {
    const registered = await request("/onboarding", {
      method: "POST", headers: { ...headers, Origin: origin }, body: new URLSearchParams({ handle: "owner" }),
    }, config);
    expect(registered.status).toBe(303);
    await request("/@owner/new", {
      method: "POST", headers: { ...headers, Origin: origin }, body: new URLSearchParams({ title: "PrivateAboutNote", body: "PrivateAboutBody" }),
    }, config);
  }
  const guide = await (await request("/guide", { headers }, config)).text();
  expect(guide).toContain('<a href="/about">Karte について</a>');

  const about = await request("/about", { headers }, config);
  expect(about.status).toBe(200);
  assertSecurity(about);
  const html = await about.text();
  expect(html).toContain('<div class="landing">');
  expect(html).toContain('<a href="/about" aria-current="page">Karte について</a>');
  expect(html).toContain('action="/auth/logout"');
  expect(html.split(`<a class="button primary" href="${href}">${label} `)).toHaveLength(3);
  expect(html).toContain(`<a href="${href}">${label} `);
  const main = html.split("<main>")[1].split("</main>")[0];
  expect(main).not.toContain("/auth/login");
  expect(html).not.toContain("PrivateAboutNote");
  expect(html).not.toContain("PrivateAboutBody");
  expect((await request(href, { headers }, config)).status).toBe(200);
});

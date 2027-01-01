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
    "https://github.com/kirimine170/Karte/releases/tag/latest-main-successful-build",
    "https://hacksick.com/karte/privacy/", "https://hacksick.com/karte/terms/",
    "https://hacksick.com/", "mailto:info@hacksick.com",
  ]) expect(html).toContain(`href="${link}"`);
  expect(html).toContain('href="/assets/landing.css"');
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

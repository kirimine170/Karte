import { expect, test } from "vitest";
import { assertSecurity, complete, email, env, request } from "./web-fixtures";

const base = "https://github.com/kirimine170/Karte/releases/download/latest-main-successful-build/";
const files = {
  windows: base + "Karte-windows-amd64.zip",
  mac: base + "Karte-macOS-apple-silicon.zip",
  intel: base + "Karte-macOS-intel.zip",
  linux: base + "Karte-linux-amd64.zip",
};
const ua = {
  windows: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
  linux: "Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0",
  android: "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/130.0.0.0 Mobile Safari/537.36",
  androidTablet: "Mozilla/5.0 (Linux; Android 13; SM-X710) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
  iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1",
  ipad: "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Version/17.0 Safari/604.1",
};

function hero(html: string) {
  return html.split('<section class="lp-hero"')[1].split("</section>")[0];
}

const desktop = [
  { name: "Windows", headers: { "User-Agent": ua.windows }, file: files.windows, label: "Windows 版をダウンロード" },
  { name: "Mac", headers: { "User-Agent": ua.mac }, file: files.mac, label: "Mac 版（Apple Silicon）をダウンロード" },
  { name: "Linux", headers: { "User-Agent": ua.linux }, file: files.linux, label: "Linux 版をダウンロード" },
  { name: "platform hint", headers: { "User-Agent": ua.windows, "Sec-CH-UA-Platform": '"Linux"' }, file: files.linux, label: "Linux 版をダウンロード" },
  { name: "Windows hint only", headers: { "Sec-CH-UA-Platform": '"Windows"' }, file: files.windows, label: "Windows 版をダウンロード" },
  { name: "macOS hint only", headers: { "Sec-CH-UA-Platform": '"macOS"' }, file: files.mac, label: "Mac 版（Apple Silicon）をダウンロード" },
];

test.each(desktop)("offers a direct download for $name to both signed-out and signed-in visitors", async ({ headers, file, label }) => {
  const { cookie } = await complete();
  for (const [path, extra] of [["/", {}], ["/about", {}], ["/about", { Cookie: cookie }]] as const) {
    const response = await request(path, { headers: { ...headers, ...extra } as Record<string, string> });
    expect(response.status).toBe(200);
    assertSecurity(response);
    expect(response.headers.get("Vary")).toBe("User-Agent, Sec-CH-UA-Platform, Sec-CH-UA-Mobile");
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    const html = await response.text();
    const top = hero(html);
    const expected = `<a class="button secondary" href="${file}">${label} `;
    expect(top).toContain(expected);
    const list = top.split("ほかの OS")[1];
    for (const item of Object.values(files)) expect(list).toContain(`href="${item}"`);
    const apps = html.split('<section class="lp-inner lp-section" id="apps"')[1].split("</section>")[0];
    expect(apps).toContain(`<a href="${file}">${label} `);
    if (file === files.mac) expect(top).toContain(`<a href="${files.intel}">Intel Mac はこちら</a>`);
    else expect(top).not.toContain("Intel Mac はこちら");
  }
});

const mobile = { notice: "デスクトップ版は PC からダウンロードしてください．" };
const unknown = { notice: "お使いの OS を選んでダウンロードしてください．" };
test.each([
  { name: "Android", headers: { "User-Agent": ua.android }, ...mobile },
  { name: "Android tablet", headers: { "User-Agent": ua.androidTablet }, ...mobile },
  { name: "iPhone", headers: { "User-Agent": ua.iphone }, ...mobile },
  { name: "iPad", headers: { "User-Agent": ua.ipad }, ...mobile },
  { name: "mobile hint", headers: { "User-Agent": ua.linux, "Sec-CH-UA-Mobile": "?1" }, ...mobile },
  { name: "Android hint", headers: { "Sec-CH-UA-Platform": '"Android"' }, ...mobile },
  { name: "Chrome OS", headers: { "User-Agent": "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0)" }, ...unknown },
  { name: "Chrome OS hint", headers: { "Sec-CH-UA-Platform": '"Chrome OS"' }, ...unknown },
  { name: "unknown", headers: { "User-Agent": "curl/8.0" }, ...unknown },
  { name: "missing", headers: {}, ...unknown },
])("lists all desktop downloads for $name", async ({ headers, notice }) => {
  const config = { ...env, WEB_ALLOWED_DOMAINS: "", PERSONAL_ALLOWED_EMAILS: email };
  const { cookie } = await complete({}, config);
  for (const [path, extra] of [["/", {}], ["/about", {}], ["/about", { Cookie: cookie }]] as const) {
    const response = await request(path, { headers: { ...headers, ...extra } as Record<string, string> }, config);
    expect(response.status).toBe(200);
    expect(response.headers.get("Vary")).toContain("User-Agent");
    const top = hero(await response.text());
    expect(top).toContain(notice);
    expect(top).not.toContain('class="button secondary"');
    for (const item of Object.values(files)) expect(top).toContain(`href="${item}"`);
  }
});

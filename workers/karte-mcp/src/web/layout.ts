import MarkdownIt from "markdown-it";
import { personalPath } from "../personal";
import { cookieValue } from "./auth";

export const escape = MarkdownIt().utils.escapeHtml;
export const stylePath = "/assets/app.css";
export const guidePath = "/assets/guide.js";
export const printPath = "/assets/print.js";
export const printScript = `document.getElementById("print").addEventListener("click", () => window.print());`;
export const themeCookie = "karte_theme";
export const themeChoice = "karte_theme_choice";
export const themeAge = 365 * 24 * 60 * 60;
export const themePath = "/assets/theme.js";
export const themeScript = `
{
  const select = document.getElementById("theme");
  const form = select.form;
  const status = document.getElementById("theme-status");
  let change = 0;
  form.addEventListener("submit", event => event.preventDefault());
  select.addEventListener("change", async () => {
    const theme = select.value;
    const current = ++change;
    if (theme === "system") delete document.documentElement.dataset.theme;
    else document.documentElement.dataset.theme = theme;
    status.textContent = "";
    try {
      // Save before navigation. The response only confirms that the cookie reached the Worker.
      document.cookie = "${themeChoice}=" + theme + "; Max-Age=${themeAge}; Path=/; Secure; SameSite=Lax";
      const result = await fetch(form.action, {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new URLSearchParams({ theme, source: "browser" }),
        keepalive: true,
      });
      if (!result.ok) throw new Error("Theme could not be saved");
    } catch {
      if (current === change) status.textContent = "配色の保存を確認できませんでした．";
    }
  });
}
`;
const security = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "private, no-store",
};

export function response(body: string | null, status: number, headers: HeadersInit = {}, script?: string,
  formTargets: string[] = []) {
  const result = new Headers(headers);
  for (const [name, value] of Object.entries(security)) {
    if (name !== "Referrer-Policy" || !result.has(name)) result.set(name, value);
  }
  const formAction = ["'self'", ...formTargets].join(" ");
  let policy = `default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action ${formAction}; frame-ancestors 'none'`;
  if (script) policy += "; script-src 'self'; connect-src 'self'";
  result.set("Content-Security-Policy", policy);
  return new Response(body, { status, headers: result });
}

export function redirect(location: string, cookies: string[] = [], status = 302) {
  const headers = new Headers({ Location: location });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return response(null, status, headers);
}

const themes = { system: "端末の設定", light: "明るい", dark: "暗い", hc: "コントラスト強" };
export type Theme = keyof typeof themes;

export function validTheme(value: string | null | undefined): Theme | undefined {
  if (value === "system" || value === "light" || value === "dark" || value === "hc") return value;
}

export function requestTheme(request: Request): Theme {
  return validTheme(cookieValue(request, themeChoice)) ?? validTheme(cookieValue(request, themeCookie)) ?? "system";
}

function hidden(name: string, value: string) {
  return `<input type="hidden" name="${name}" value="${escape(value)}">`;
}

type Section = "personal" | "keys" | "guide" | "shared" | "admin";
export type PageContext = {
  url: URL;
  theme: Theme;
  viewer?: { handle?: string; shared: boolean; admin: boolean };
};
type PageOptions = {
  status?: number; headers?: HeadersInit; section?: Section; script?: string | string[]; next?: string;
  plainHeader?: boolean; formTargets?: string[]; landing?: boolean;
};

function header({ theme, viewer, url }: PageContext, next: string, section?: Section) {
  const link = (key: Section, href: string, label: string) =>
    `<a href="${escape(href)}"${section === key ? ' aria-current="page"' : ""}>${label}</a>`;
  const home = personalPath(viewer?.handle);
  return `<header class="topbar"><nav aria-label="上のメニュー">
<a class="brand" href="/"><img class="brand-mark" src="/favicon.svg" alt="" width="24" height="24">Karte</a>
<div class="nav-links">
${viewer ? link("personal", home, viewer.handle ? "Karte Personal" : "個人 ID を登録") : ""}
${viewer?.handle ? link("keys", home + "/connect", "AI 接続キー") : ""}
${link("guide", "/guide", "接続ガイド")}
${viewer?.shared ? link("shared", "/", "Karte Team") : ""}
${viewer?.admin ? link("admin", "/admin", "管理") : ""}
${viewer ? `<a href="/about"${url.pathname === "/about" ? ' aria-current="page"' : ""}>Karte について</a>` : ""}
</div>
<div class="controls">
<form action="/theme" method="post">
${hidden("next", next)}
<label for="theme">配色</label><select id="theme" name="theme">
${Object.entries(themes).map(([value, label]) =>
  `<option value="${value}"${value === theme ? " selected" : ""}>${label}</option>`).join("")}
</select><noscript><button class="button secondary">適用</button></noscript></form>
${viewer ? '<form action="/auth/logout" method="post"><button class="button secondary">ログアウト</button></form>' :
  '<a class="button primary" href="/auth/login">ログイン</a>'}
<span id="theme-status" role="status" class="theme-status"></span>
</div></nav></header>`;
}

export function page(title: string, body: string, context: PageContext,
  { status = 200, headers, section, script, next = context.url.pathname + context.url.search,
    plainHeader = false, formTargets, landing = false }: PageOptions = {}) {
  const result = new Headers(headers);
  result.set("Content-Type", "text/html; charset=utf-8");
  if (!result.has("Referrer-Policy")) result.set("Referrer-Policy", "same-origin");
  const theme = context.theme === "system" ? "" : ` data-theme="${context.theme}"`;
  const scripts = plainHeader ? [] : [themePath, ...(typeof script === "string" ? [script] : script ?? [])];
  return response(`<!doctype html>
<html lang="ja"${theme}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title>
<link rel="icon" href="/favicon.ico" sizes="48x48"><link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png">
<link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"><link rel="stylesheet" href="${stylePath}">
${landing ? `<meta name="description" content="Karte は，Markdown でメモや資料を残すノートアプリです．デスクトップ版，ブラウザ版，AI からノートを読み書きできます．"><link rel="stylesheet" href="/assets/landing.css">` : ""}
${scripts.map(path => `<script src="${path}" defer></script>`).join("")}</head>
<body>${plainHeader ? '<header class="topbar"><div class="brand"><img class="brand-mark" src="/favicon.svg" alt="" width="24" height="24">Karte</div></header>' : header(context, next, section)}
${body}</body></html>`, status, result, scripts.at(-1), formTargets);
}

export function listBack(path: string, query: string, label: string) {
  const href = query ? path + "?" + new URLSearchParams({ q: query }) : path;
  return `<div class="actions list-back"><a class="button secondary" href="${escape(href)}">${label}</a></div>`;
}

export function message(title: string, body: string, context: PageContext, status: number, headers?: HeadersInit) {
  const result = new Headers(headers);
  result.set("Referrer-Policy", "no-referrer");
  return page(title, `<main class="message">${body}</main>`, context, { status, headers: result, next: "/" });
}

export function missingPage(context: PageContext) {
  const handle = context.viewer?.handle;
  return message("ページが見つかりません | Karte", `<h1>ページが見つかりません</h1>
<div class="actions"><a class="button primary" href="${escape(personalPath(handle))}">${handle ? "Karte Personal を開く" : "個人 ID を登録"}</a>
<a class="button secondary" href="/guide">接続ガイド</a>
<a class="button secondary" href="/">トップ</a></div>`, context, 404);
}

export function formError(id: string, error?: string) {
  return error ? `<p role="alert" id="${id}">${escape(error)}</p>` : "";
}

export function invalidField(id: string, invalid?: boolean, hint?: string) {
  const description = [hint, invalid ? id : undefined].filter(Boolean).join(" ");
  return (description ? ` aria-describedby="${description}"` : "") + (invalid ? ' aria-invalid="true"' : "");
}

const tokyoFormat = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});

export function tokyoTime(value: string) {
  const date = Date.parse(value);
  return Number.isFinite(date) ? `<time datetime="${escape(value)}">${tokyoFormat.format(date)}</time>` : "日時不明";
}

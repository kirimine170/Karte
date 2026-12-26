import MarkdownIt from "markdown-it";
import { personalPath } from "../personal";

export const escape = MarkdownIt().utils.escapeHtml;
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
    document.documentElement.dataset.theme = theme;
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
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "private, no-store",
};

export function response(body: string | null, status: number, headers: HeadersInit = {}, script?: string) {
  const result = new Headers(headers);
  for (const [name, value] of Object.entries(security)) {
    if (name !== "Referrer-Policy" || !result.has(name)) result.set(name, value);
  }
  if (script) {
    const images = script === guidePath ? "; img-src 'self'" : "";
    result.set("Content-Security-Policy", security["Content-Security-Policy"] + "; script-src 'self'; connect-src 'self'" + images);
  }
  return new Response(body, { status, headers: result });
}

export function redirect(location: string, cookies: string[] = [], status = 302) {
  const headers = new Headers({ Location: location });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return response(null, status, headers);
}

const themes = { light: "明るい", dark: "暗い", hc: "コントラスト強" };
export type Theme = keyof typeof themes;

export function validTheme(value: string | null | undefined): Theme {
  return value === "dark" || value === "hc" ? value : "light";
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
type PageOptions = { status?: number; headers?: HeadersInit; section?: Section; script?: string; next?: string };

function header({ theme, viewer }: PageContext, next: string, section?: Section) {
  const link = (key: Section, href: string, label: string) =>
    `<a href="${escape(href)}"${section === key ? ' aria-current="page"' : ""}>${label}</a>`;
  const home = personalPath(viewer?.handle);
  return `<header class="topbar"><nav aria-label="上のメニュー">
<a class="brand" href="/">Karte</a>
<div class="nav-links">
${viewer ? link("personal", home, viewer.handle ? "個人 Karte" : "個人 ID を登録") : ""}
${viewer?.handle ? link("keys", home + "/connect", "AI 接続キー") : ""}
${link("guide", "/guide", "接続ガイド")}
${viewer?.shared ? link("shared", "/", "共有 Karte") : ""}
${viewer?.admin ? link("admin", "/admin", "管理") : ""}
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
  { status = 200, headers, section, script, next = context.url.pathname + context.url.search }: PageOptions = {}) {
  const result = new Headers(headers);
  result.set("Content-Type", "text/html; charset=utf-8");
  if (!result.has("Referrer-Policy")) result.set("Referrer-Policy", "same-origin");
  return response(`<!doctype html>
<html lang="ja" data-theme="${context.theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><link rel="stylesheet" href="/assets/app.css">
<script src="${themePath}" defer></script>${script ? `<script src="${script}" defer></script>` : ""}</head>
<body>${header(context, next, section)}
${body}</body></html>`, status, result, script ?? themePath);
}

export function message(title: string, body: string, context: PageContext, status: number, headers?: HeadersInit) {
  const result = new Headers(headers);
  result.set("Referrer-Policy", "no-referrer");
  return page(title, `<main class="message">${body}</main>`, context, { status, headers: result, next: "/" });
}

export function missingPage(context: PageContext) {
  return message("ページが見つかりません | Karte", `<h1>ページが見つかりません</h1>
<div class="actions"><a class="button primary" href="${escape(personalPath(context.viewer?.handle))}">自分の Karte</a>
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

import MarkdownIt from "markdown-it";
import { personalPath } from "../personal";

export const escape = MarkdownIt().utils.escapeHtml;
export const guidePath = "/assets/guide.js";
export const printPath = "/assets/print.js";
export const printScript = `document.getElementById("print").addEventListener("click", () => window.print());`;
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
    result.set("Content-Security-Policy", security["Content-Security-Policy"] + "; script-src 'self'" + images);
  }
  return new Response(body, { status, headers: result });
}

export function redirect(location: string, cookies: string[] = [], status = 302) {
  const headers = new Headers({ Location: location });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return response(null, status, headers);
}

const themes = { light: "明るい", dark: "暗い", hc: "コントラスト強" };
export const themeCookie = "karte_theme";
export type Theme = keyof typeof themes;

export function validTheme(value: string | null | undefined): Theme {
  return value === "dark" || value === "hc" ? value : "light";
}

function hidden(name: string, value: string) {
  return `<input type="hidden" name="${name}" value="${escape(value)}">`;
}

export function page(title: string, body: string, theme: Theme, status = 200, location?: URL, headers = new Headers(), script?: string, navigation?: string) {
  const controls = location ? `<div class="controls">
<form action="/theme" method="post">
${hidden("next", location.pathname + location.search)}
<label for="theme">配色</label><select id="theme" name="theme">
${Object.entries(themes).map(([value, label]) =>
  `<option value="${value}"${value === theme ? " selected" : ""}>${label}</option>`).join("")}
</select><button class="secondary">適用</button></form>
${navigation === undefined ? '<a href="/auth/login">ログイン</a>' :
  `${navigation}<form action="/auth/logout" method="post"><button class="secondary">ログアウト</button></form>`}
</div>` : "";
  headers.set("Content-Type", "text/html; charset=utf-8");
  if (location) headers.set("Referrer-Policy", "same-origin");
  return response(`<!doctype html>
<html lang="ja" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><link rel="stylesheet" href="/assets/app.css">${script ? `<script src="${script}" defer></script>` : ""}</head>
<body><header class="topbar"><nav aria-label="上のメニュー"><a class="brand" href="/">Karte</a>${controls}</nav></header>
${body}</body></html>`, status, headers, script);
}

export function message(title: string, body: string, theme: Theme, status: number, headers?: Headers) {
  return page(title, `<main class="message">${body}</main>`, theme, status, undefined, headers);
}

export const guideLink = '<a href="/guide">AI とつなぐ</a>';

export function personalLink(handle?: string, action = false) {
  const label = handle ? `${action ? "自分の" : "個人"} Karte (/@${escape(handle)})${action ? " を開く" : ""}`
    : `個人 ID を登録${action ? "する" : ""}`;
  return `<a${action ? ' class="button"' : ""} href="${escape(personalPath(handle))}">${label}</a>`;
}

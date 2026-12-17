import MarkdownIt from "markdown-it";
import { listDocuments, read } from "../documents";
import { audit } from "../mcp";
import { webScope } from "../policy";
import type { Env } from "../shared";
import { syncNotice } from "../sync/health";
import { callback, cookie, cookieValue, login, loginCookie, session, sessionCookie, webConfig } from "./auth";
import { renderNote, useCsv } from "./csv";
import { css } from "./style";

const markdown = new MarkdownIt({ html: false });
markdown.disable("image");
useCsv(markdown);
markdown.validateLink = href => {
  try {
    const url = new URL(href, "https://karte.invalid/");
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

const escape = markdown.utils.escapeHtml;
const printPath = "/assets/print.js";
const printScript = `document.getElementById("print").addEventListener("click", () => window.print());`;
const security = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "private, no-store",
};

function response(body: string | null, status: number, headers: HeadersInit = {}, printable = false) {
  const result = new Headers(headers);
  for (const [name, value] of Object.entries(security)) result.set(name, value);
  if (printable) {
    result.set("Content-Security-Policy", security["Content-Security-Policy"] + "; script-src 'self'");
  }
  return new Response(body, { status, headers: result });
}

function redirect(location: string, cookies: string[] = []) {
  const headers = new Headers({ Location: location });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return response(null, 302, headers);
}

const themes = { light: "明るい", dark: "暗い", hc: "コントラスト強" };
const themeCookie = "karte_theme";
type Theme = keyof typeof themes;

function validTheme(value: string | null | undefined): Theme {
  return value === "dark" || value === "hc" ? value : "light";
}

function hidden(name: string, value: string) {
  return `<input type="hidden" name="${name}" value="${escape(value)}">`;
}

function page(title: string, body: string, theme: Theme, status = 200, location?: URL, headers = new Headers(), printable = false) {
  const controls = location ? `<div class="controls">
<form action="${escape(location.pathname)}" method="get">
${["id", "q"].map(key => {
  const value = location.searchParams.get(key);
  return value === null ? "" : hidden(key, value);
}).join("")}
<label for="theme">配色</label><select id="theme" name="theme">
${Object.entries(themes).map(([value, label]) =>
  `<option value="${value}"${value === theme ? " selected" : ""}>${label}</option>`).join("")}
</select><button class="secondary">適用</button></form>
<form action="/auth/logout" method="post"><button class="secondary">ログアウト</button></form>
</div>` : "";
  headers.set("Content-Type", "text/html; charset=utf-8");
  return response(`<!doctype html>
<html lang="ja" data-theme="${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><link rel="stylesheet" href="/assets/app.css">${printable ? `<script src="${printPath}" defer></script>` : ""}</head>
<body><header class="topbar"><nav aria-label="上のメニュー"><a class="brand" href="/">Karte</a>${controls}</nav></header>
${body}</body></html>`, status, headers, printable);
}

function message(title: string, body: string, theme: Theme, status: number, headers?: Headers) {
  return page(title, `<main class="message">${body}</main>`, theme, status, undefined, headers);
}

const sensitivityLabels = new Map([
  ["internal", "内部向け"], ["public", "公開"], ["confidential", "機密"], ["restricted", "閲覧制限あり"],
]);
const kindLabels = new Map([["note", "メモ"], ["report", "日報"], ["message", "メッセージ"]]);
const dateFormat = new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeZone: "Asia/Tokyo" });
const dateTimeFormat = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});

function metadata(doc: { project: string; kind: string; sensitivity: string; updated_at: string }) {
  const fields = [
    ["プロジェクト", doc.project],
    ["種類", kindLabels.get(doc.kind) ?? doc.kind],
    ["公開範囲", sensitivityLabels.get(doc.sensitivity) ?? doc.sensitivity],
  ];
  const date = Date.parse(doc.updated_at);
  const formatter = /^\d{4}-\d{2}-\d{2}$/.test(doc.updated_at) ? dateFormat : dateTimeFormat;
  const updated = Number.isNaN(date) ? "日時不明"
    : `<time datetime="${escape(doc.updated_at)}">${formatter.format(date)}</time>`;
  return `<dl class="meta">${fields.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join("")}
<div><dt>更新日（日本時間）</dt><dd>${updated}</dd></div></dl>`;
}

function documentHref(id: string) {
  // Browsers remove dot segments before sending the request, even when encoded.
  return id === "." || id === ".." ? "/doc/?id=" + id : "/doc/" + encodeURIComponent(id);
}

async function workspace(env: Env, actor: string, url: URL, theme: Theme) {
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 500);
  const { status, results } = await listDocuments(env.DB, webScope("search"), query);
  if (query) await audit(env.AUDIT, actor, "search", status, results.length, null);

  let id: string | undefined;
  let title = "プレビュー";
  let preview = "<p>左の一覧から文書を選ぶか，検索してください．</p>";
  let code = 200;
  let printable = false;
  if (url.pathname !== "/") {
    const dot = url.searchParams.get("id");
    try {
      id = url.pathname === "/doc/" && (dot === "." || dot === "..")
        ? dot
        : decodeURIComponent(url.pathname.slice(5));
    } catch {
      // An invalid path is shown as a missing document.
    }

    const found = id === undefined ? undefined : await read(env.DB, webScope("read"), id);
    if (found) await audit(env.AUDIT, actor, "read", found.status, Number(!!found.document), null);
    if (found?.document) {
      const doc = found.document;
      title = doc.title;
      printable = true;
      preview = `${metadata(doc)}<article>${await renderNote(markdown, env.DB, env.DRIVE_ROOT_FOLDER_ID, doc)}</article>`;
    } else {
      title = "文書が見つかりません．";
      preview = "";
      code = 404;
    }
  }

  const items = results.map(doc => {
    const href = new URL(documentHref(doc.doc_id), url.origin);
    if (query) href.searchParams.set("q", query);
    return `<li><a href="${escape(href.pathname + href.search)}"${doc.doc_id === id ? ' aria-current="page"' : ""}>
<span class="doc-title">${escape(doc.title)}</span><span class="doc-path">${escape(doc.path)}</span></a></li>`;
  }).join("");
  const list = items ? `<ul class="documents">${items}</ul>` : "<p>文書が見つかりませんでした．</p>";
  const notice = await syncNotice(env.DB).catch(() => undefined);
  const banner = notice ? `<p class="sync-notice" role="status">${escape(notice.message)}</p>` : "";
  return page(`${title} | Karte`, `${banner}<div class="workspace">
<aside class="sidebar" aria-labelledby="list-title">
<form action="/" method="get" role="search"><label for="q">検索する言葉</label>
<div class="search"><input id="q" name="q" type="search" maxlength="500" value="${escape(query)}"><button>検索</button></div></form>
<h2 id="list-title">${query ? "検索結果" : "最近の文書"}</h2>
<div class="list">${list}</div></aside>
<main class="preview"><div class="paper"><h1>${escape(title)}</h1>
${printable ? '<button id="print" class="secondary" type="button">印刷</button>' : ""}${preview}</div></main>
</div>`, theme, code, url, undefined, printable);
}

export async function web(request: Request, env: Env, url: URL) {
  const config = webConfig(env, request, url);
  if (!config) return response("404", 404);
  const path = url.pathname;
  const theme = validTheme(cookieValue(request, themeCookie));
  if (path === "/auth/logout") {
    if (request.method !== "POST") return response(null, 405, { Allow: "POST" });
    const origin = request.headers.get("Origin");
    const sameOrigin = origin === url.origin ||
      ((!origin || origin === "null") && request.headers.get("Sec-Fetch-Site") === "same-origin");
    if (!sameOrigin) return response(null, 403);
    const headers = new Headers();
    headers.append("Set-Cookie", cookie(sessionCookie));
    headers.append("Set-Cookie", cookie(loginCookie));
    return message("ログアウト | Karte", '<h1>ログアウトしました．</h1><p><a href="/auth/login">ログイン</a></p>', theme, 200, headers);
  }
  if (request.method !== "GET") return response(null, 405, { Allow: "GET" });
  if (path === "/assets/app.css") return response(css, 200, { "Content-Type": "text/css; charset=utf-8" });
  if (path === printPath) return response(printScript, 200, { "Content-Type": "text/javascript; charset=utf-8" });
  try {
    if (path === "/auth/login") {
      const start = await login(config);
      return redirect(start.location, [start.cookie]);
    }
    if (path === "/auth/callback") {
      const signed = await callback(request, url, config).catch(() => undefined);
      if (signed) return redirect("/", [signed, cookie(loginCookie)]);
      return message("ログインできません | Karte", '<h1>ログインできませんでした．</h1><p><a href="/auth/login">もう一度試す</a></p>',
        theme, 403, new Headers({ "Set-Cookie": cookie(loginCookie) }));
    }
    if (path !== "/" && !path.startsWith("/doc/")) return response("404", 404);
    const email = await session(request, config);
    if (!email) return redirect("/auth/login");
    if (url.searchParams.has("theme")) {
      const selected = validTheme(url.searchParams.get("theme"));
      url.searchParams.delete("theme");
      // Set the preference and return to the current document or search.
      return redirect(path + url.search, [cookie(themeCookie, selected, 365 * 24 * 60 * 60)]);
    }
    return await workspace(env, "web:" + email, url, theme);
  } catch {
    return message("表示できません | Karte", "<h1>画面を表示できませんでした．</h1>", theme, 500);
  }
}

import MarkdownIt from "markdown-it";
import { read, search } from "../documents";
import { audit } from "../mcp";
import { webScope } from "../policy";
import type { Env } from "../shared";
import { callback, cookie, login, loginCookie, session, sessionCookie, webConfig } from "./auth";
import { css } from "./style";

const markdown = new MarkdownIt({ html: false });
markdown.disable("image");
markdown.validateLink = href => {
  try {
    const url = new URL(href, "https://karte.invalid/");
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

const escape = markdown.utils.escapeHtml;
const security = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cache-Control": "private, no-store",
};

function response(body: string | null, status: number, headers: HeadersInit = {}) {
  const result = new Headers(headers);
  for (const [name, value] of Object.entries(security)) result.set(name, value);
  return new Response(body, { status, headers: result });
}

function redirect(location: string, cookies: string[] = []) {
  const headers = new Headers({ Location: location });
  for (const value of cookies) headers.append("Set-Cookie", value);
  return response(null, 302, headers);
}

function page(title: string, body: string, status = 200, signedIn = false, headers = new Headers()) {
  const logout = signedIn ? '<form action="/auth/logout" method="post"><button>ログアウト</button></form>' : "";
  headers.set("Content-Type", "text/html; charset=utf-8");
  return response(`<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escape(title)}</title><link rel="stylesheet" href="/assets/app.css"></head>
<body><header><nav><a href="/">Karte</a>${logout}</nav></header><main>${body}</main></body></html>`, status, headers);
}

function metadata(doc: { project: string; kind: string; sensitivity: string; updated_at: string }) {
  const fields = [["プロジェクト", doc.project], ["種類", doc.kind], ["公開範囲", doc.sensitivity], ["更新日", doc.updated_at]];
  return `<dl class="meta">${fields.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join("")}</dl>`;
}

function documentHref(id: string) {
  // Browsers remove dot segments before sending the request, even when encoded.
  return id === "." || id === ".." ? "/doc/?id=" + id : "/doc/" + encodeURIComponent(id);
}

async function searchPage(env: Env, actor: string, url: URL) {
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, 500);
  const result = query ? await search(env.DB, webScope("search"), query, 20) : undefined;
  if (result) await audit(env.AUDIT, actor, "search", result.status, result.results.length, null);
  const items = result?.results.map(doc => `<li><h2><a href="${escape(documentHref(doc.doc_id))}">${escape(doc.title)}</a></h2>
${metadata(doc)}<p>${escape(doc.snippet)}</p></li>`).join("");
  const results = items ? `<ul class="results">${items}</ul>` : result ? "<p>文書が見つかりませんでした．</p>" : "";
  return page("文書を探す | Karte", `<h1>文書を探す</h1><form action="/" method="get">
<label for="q">検索する言葉</label><div class="search">
<input id="q" name="q" type="search" maxlength="500" value="${escape(query)}"><button>検索</button></div></form>${results}`,
    200, true);
}

async function documentPage(env: Env, actor: string, url: URL) {
  let id: string;
  try {
    const dot = url.searchParams.get("id");
    id = url.pathname === "/doc/" && (dot === "." || dot === "..")
      ? dot
      : decodeURIComponent(url.pathname.slice(5));
  } catch {
    return missingDocument();
  }
  const { status, document } = await read(env.DB, webScope("read"), id);
  await audit(env.AUDIT, actor, "read", status, Number(!!document), null);
  if (!document) return missingDocument();
  return page(`${document.title} | Karte`, `<h1>${escape(document.title)}</h1>${metadata(document)}
<article>${markdown.render(document.body)}</article>`, 200, true);
}

function missingDocument() {
  return page("文書が見つかりません | Karte", "<h1>文書が見つかりません．</h1>", 404, true);
}

export async function web(request: Request, env: Env, url: URL) {
  const config = webConfig(env, request, url);
  if (!config) return response("404", 404);
  const path = url.pathname;
  if (path === "/auth/logout") {
    if (request.method !== "POST") return response(null, 405, { Allow: "POST" });
    const origin = request.headers.get("Origin");
    const sameOrigin = origin === url.origin ||
      ((!origin || origin === "null") && request.headers.get("Sec-Fetch-Site") === "same-origin");
    if (!sameOrigin) return response(null, 403);
    const headers = new Headers();
    headers.append("Set-Cookie", cookie(sessionCookie));
    headers.append("Set-Cookie", cookie(loginCookie));
    return page("ログアウト | Karte", '<h1>ログアウトしました．</h1><p><a href="/auth/login">ログイン</a></p>', 200, false, headers);
  }
  if (request.method !== "GET") return response(null, 405, { Allow: "GET" });
  if (path === "/assets/app.css") return response(css, 200, { "Content-Type": "text/css; charset=utf-8" });
  try {
    if (path === "/auth/login") {
      const start = await login(config);
      return redirect(start.location, [start.cookie]);
    }
    if (path === "/auth/callback") {
      const signed = await callback(request, url, config).catch(() => undefined);
      if (signed) return redirect("/", [signed, cookie(loginCookie)]);
      return page("ログインできません | Karte", '<h1>ログインできませんでした．</h1><p><a href="/auth/login">もう一度試す</a></p>',
        403, false, new Headers({ "Set-Cookie": cookie(loginCookie) }));
    }
    if (path !== "/" && !path.startsWith("/doc/")) return response("404", 404);
    const email = await session(request, config);
    if (!email) return redirect("/auth/login");
    const actor = "web:" + email;
    return path === "/" ? await searchPage(env, actor, url) : await documentPage(env, actor, url);
  } catch {
    return page("表示できません | Karte", "<h1>画面を表示できませんでした．</h1>", 500);
  }
}

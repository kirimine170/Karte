import MarkdownIt from "markdown-it";
import { listDocuments, read } from "../documents";
import { audit } from "../mcp";
import { webScope } from "../policy";
import type { Env } from "../shared";
import { syncNotice } from "../sync/health";
import { admin, adminLink } from "./admin";
import { callback, list, cookie, cookieValue, isSameOrigin, login, loginCookie, safeNext, session, sessionCookie, webConfig } from "./auth";
import { renderNote, useCsv } from "./csv";
import { personalHandle, personalPath } from "../personal";
import { escape, guideLink, guidePath, message, page, personalLink, printPath, printScript, redirect, response, themeCookie,
  validTheme, type Theme } from "./layout";
import { guide, guideScript } from "./guide";
import { onboarding, personalWorkspace, readForm } from "./personal";
import { personalConnect } from "./personal-connect";
import { css } from "./style";

const markdown = new MarkdownIt({ html: false });
markdown.disable("image");
markdown.core.ruler.after("block", "table_alignment", state => {
  for (const token of state.tokens) {
    if (token.type !== "th_open" && token.type !== "td_open") continue;
    const style = token.attrGet("style");
    const align = typeof style === "string" ? /^text-align:(left|center|right)$/.exec(style)?.[1] : undefined;
    if (align) token.attrs = [["class", "align-" + align]];
  }
});
useCsv(markdown);
markdown.validateLink = href => {
  try {
    const url = new URL(href, "https://karte.invalid/");
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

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

async function workspace(env: Env, actor: string, url: URL, theme: Theme, handle: string | undefined, adminNav: string) {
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
</div>`, theme, code, url, undefined, printable ? printPath : undefined, guideLink + personalLink(handle) + adminNav);
}

function isAdmin(env: Env, email: string) {
  return list(env.ADMIN_EMAILS).has(email);
}

export async function adminPage(request: Request, env: Env, url: URL) {
  const config = webConfig(env, request, url);
  if (!config) return;
  const user = await session(request, config).catch(() => undefined);
  if (!user || !isAdmin(env, user.email)) return;
  if (request.method !== "GET") return response(null, 405, { Allow: "GET" });
  const theme = validTheme(cookieValue(request, themeCookie));
  try {
    return await admin(env, url, theme, user.shared);
  } catch {
    return message("表示できません | Karte", "<h1>画面を表示できませんでした．</h1>", theme, 500);
  }
}

export async function web(request: Request, env: Env, url: URL) {
  const config = webConfig(env, request, url);
  if (!config) return response("404", 404);
  const path = url.pathname;
  const theme = validTheme(cookieValue(request, themeCookie));
  const post = request.method === "POST";
  const personal = path.startsWith("/@");
  if (post && !isSameOrigin(request, url.origin)) return response(null, 403);
  if (path === "/theme") {
    if (!post) return response(null, 405, { Allow: "POST" });
    const form = await readForm(request, 24576);
    if (!form) return response(null, 400);
    const target = safeNext(form.get("next"), 8192) ?? "/";
    return redirect(target, [cookie(themeCookie, validTheme(form.get("theme")), 365 * 24 * 60 * 60)], 303);
  }
  if (path === "/auth/logout") {
    if (!post) return response(null, 405, { Allow: "POST" });
    const headers = new Headers();
    headers.append("Set-Cookie", cookie(sessionCookie));
    headers.append("Set-Cookie", cookie(loginCookie));
    return message("ログアウト | Karte", '<h1>ログアウトしました．</h1><p><a href="/auth/login">ログイン</a></p>', theme, 200, headers);
  }
  const allowPost = path === "/onboarding" || personal;
  if (request.method !== "GET" && !(post && allowPost)) {
    return response(null, 405, { Allow: allowPost ? "GET, POST" : "GET" });
  }
  if (path === "/assets/app.css") return response(css, 200, { "Content-Type": "text/css; charset=utf-8" });
  if (env.ASSETS && /^\/assets\/guide\/[a-z-]+\.webp$/.test(path)) {
    return env.ASSETS.fetch(url.origin + path);
  }
  if (path === printPath || path === guidePath) {
    return response(path === printPath ? printScript : guideScript, 200, { "Content-Type": "text/javascript; charset=utf-8" });
  }
  try {
    if (path === "/auth/login") {
      const start = await login(config, undefined, url.searchParams.get("next"));
      return redirect(start.location, [start.cookie]);
    }
    if (path === "/auth/callback") {
      const signed = await callback(request, url, config).catch(() => undefined);
      if (signed) {
        const target = signed.next ?? (signed.shared ? "/" : personalPath(await personalHandle(env.DB, signed.email)));
        return redirect(target, [signed.cookie, cookie(loginCookie)]);
      }
      return message("ログインできません | Karte", '<h1>ログインできませんでした．</h1><p><a href="/auth/login">もう一度試す</a></p>',
        theme, 403, new Headers({ "Set-Cookie": cookie(loginCookie) }));
    }

    const sharedPage = path === "/" || path.startsWith("/doc/");
    const personalPage = allowPost || path === "/register";
    const guidePage = path === "/guide" || path === "/connect";
    if (!sharedPage && !personalPage && !guidePage) return response("404", 404);

    const user = await session(request, config);
    const adminNav = user && isAdmin(env, user.email) ? adminLink : "";
    if (!user && personalPage) return redirect("/auth/login?next=" + encodeURIComponent(path + url.search));
    if (!user && sharedPage && path !== "/") return redirect("/auth/login");
    if (path === "/register") return redirect("/onboarding");

    const handle = user && await personalHandle(env.DB, user.email);
    if (user && !user.shared && sharedPage) return redirect(personalPath(handle));
    const match = personal ? /^\/@([^/]+)(?:\/(.*))?$/.exec(path) : null;
    if (personal && (!handle || match?.[1] !== handle)) return response("404", 404);
    if (guidePage || !user) return guide(url, theme, user, handle, adminNav);
    const navigation = guideLink + (user.shared ? '<a href="/">共有 Karte</a>' : "") + adminNav;
    if (path === "/onboarding") return await onboarding(request, env.DB, url, user.email, handle, theme, navigation);
    if (match && handle) {
      if (match[2] === "connect") return await personalConnect(request, env.DB, url, handle, user, theme, navigation);
      const links = navigation + `<a href="${personalPath(handle)}/connect">AI 接続キー</a>`;
      return await personalWorkspace(request, env.DB, url, handle, match[2] ?? "", theme, links, body => markdown.render(body));
    }
    return await workspace(env, "web:" + user.email, url, theme, handle, adminNav);
  } catch {
    return message("表示できません | Karte", "<h1>画面を表示できませんでした．</h1>", theme, 500);
  }
}

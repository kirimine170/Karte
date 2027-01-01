import MarkdownIt from "markdown-it";
import { listDocuments, read, webQueryLimit, webRecentLimit, webSearchLimit } from "../documents";
import { audit } from "../mcp";
import { oauthConfig } from "../oauth";
import { webScope } from "../policy";
import type { Env } from "../shared";
import { syncNotice } from "../sync/health";
import { admin } from "./admin";
import { callback, list, cookie, cookieValue, isSameOrigin, login, loginCookie, loginNext, safeNext, session, sessionCookie, webConfig } from "./auth";
import { renderNote, useCsv } from "./csv";
import { personalHandle, personalPath } from "../personal";
import { ephyLink, ephyUnlink } from "./ephy";
import { escape, guidePath, listBack, message, missingPage, page, printPath, printScript, redirect, requestTheme, response,
  stylePath, themeAge, themeChoice, themeCookie, themePath, themeScript, validTheme, type PageContext } from "./layout";
import { guide, guideScript } from "./guide";
import { landing, landingCss, landingStyle } from "./landing";
import { onboarding, onboardingPath, onboardingScript, personalWorkspace, readForm } from "./personal";
import { personalConnect, revokeConfirmation } from "./personal-connect";
import { css } from "./style";

const scripts = new Map([
  [printPath, printScript], [guidePath, guideScript], [themePath, themeScript], [onboardingPath, onboardingScript],
]);
const iconPaths = new Map([
  ["/favicon.svg", "image/svg+xml"], ["/favicon.ico", "image/x-icon"],
  ["/favicon-32x32.png", "image/png"], ["/apple-touch-icon.png", "image/png"],
]);
const personalRoute = /^\/@([^/]+)(?:\/(.*))?$/;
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

async function workspace(env: Env, actor: string, context: PageContext) {
  const { url } = context;
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, webQueryLimit);
  const { status, results } = await listDocuments(env.DB, webScope("search"), query);
  if (query) await audit(env.AUDIT, actor, "search", status, results.length, null);

  let id: string | undefined;
  let title = "Karte Team";
  let preview = "<p>一覧から文書を選ぶか，検索してください．</p>";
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
    } else return missingPage(context);
  }

  const items = results.map(doc => {
    const href = new URL(documentHref(doc.doc_id), url.origin);
    if (query) href.searchParams.set("q", query);
    return `<li><a href="${escape(href.pathname + href.search)}"${doc.doc_id === id ? ' aria-current="page"' : ""}>
<span class="doc-title">${escape(doc.title)}</span><span class="doc-path">${escape(doc.path)}</span></a></li>`;
  }).join("");
  const empty = query ? `「${escape(query)}」に一致する文書はありません．` : "まだ文書はありません．";
  const list = items ? `<ul class="documents">${items}</ul>` : `<p>${empty}</p>`;
  const limit = query ? webSearchLimit : webRecentLimit;
  const capped = results.length === limit ? `<p class="search-limit">上位 ${limit} 件を表示しています．</p>` : "";
  const notice = await syncNotice(env.DB).catch(() => undefined);
  const banner = notice ? `<p class="sync-notice" role="status">${escape(notice.message)}</p>` : "";
  return page(printable ? `${title} | Karte Team` : title, `${banner}<main class="workspace ${printable ? "has-detail" : "list-only"}">
<section class="sidebar" aria-labelledby="list-title">
${printable ? "" : '<h1 class="list-heading">Karte Team</h1>'}
<form action="/" method="get" role="search"><label for="q">検索する言葉</label>
<div class="search"><input id="q" name="q" type="search" maxlength="${webQueryLimit}" value="${escape(query)}"><button class="button secondary">検索</button></div></form>
<div class="search-summary"><h2 id="list-title">${query ? `検索結果 ${results.length} 件` : "最近の文書"}</h2>
${query ? '<a href="/">検索をクリア</a>' : ""}</div>
${capped}
<div class="list">${list}</div></section>
<div class="preview"><div class="paper">${printable ? listBack("/", query, "文書一覧へ戻る") : ""}<h1>${escape(title)}</h1>
${printable ? '<button id="print" class="button secondary" type="button">印刷</button>' : ""}${preview}</div></div>
</main>`, context, { section: "shared", script: printable ? printPath : undefined });
}

type User = NonNullable<Awaited<ReturnType<typeof session>>>;

function isAdmin(env: Env, user: User) {
  return list(env.ADMIN_EMAILS).has(user.email);
}

async function setViewer(context: PageContext, env: Env, user: User) {
  const viewer = context.viewer ??= { shared: user.shared, admin: isAdmin(env, user) };
  viewer.handle = await personalHandle(env.DB, user.email);
}

function unavailable(context: PageContext) {
  return message("表示できません | Karte", "<h1>画面を表示できませんでした．</h1>", context, 500);
}

function acceptsPage(request: Request) {
  const accept = request.headers.get("Accept");
  if (!accept) return request.method === "GET";
  return accept.split(",").some(entry => {
    const [type, ...params] = entry.split(";").map(part => part.trim().toLowerCase());
    return type === "text/html" && !params.some(param => /^q\s*=\s*0(?:\.0*)?$/.test(param));
  });
}

export async function webFallback(request: Request, env: Env, url: URL) {
  const adminPath = url.pathname === "/admin";
  const personalHead = request.method === "HEAD" && personalRoute.exec(url.pathname);
  const html = acceptsPage(request);
  if (!adminPath && !personalHead && !html) return;
  const config = webConfig(env, request, url);
  if (!config) return;
  const user = await session(request, config).catch(() => undefined);
  const allowed = adminPath && user && isAdmin(env, user);
  if (!allowed && !personalHead && !html) return;
  if (allowed && request.method !== "GET") return response(null, 405, { Allow: "GET" });
  const context: PageContext = { url, theme: requestTheme(request) };
  if (!allowed) {
    if (user) await setViewer(context, env, user).catch(() => undefined);
    if (personalHead && personalHead[1] === context.viewer?.handle) {
      return response(null, 405, { Allow: "GET, POST" });
    }
    if (!html) return;
    const missing = missingPage(context);
    return request.method === "HEAD" ? new Response(null, missing) : missing;
  }
  try {
    await setViewer(context, env, user);
    return await admin(env, context);
  } catch {
    return unavailable(context);
  }
}

export async function web(request: Request, env: Env, url: URL) {
  const path = url.pathname;
  const config = webConfig(env, request, url);
  if (env.ASSETS && iconPaths.has(path) && (config || oauthConfig(env, request, url))) {
    if (request.method !== "GET" && request.method !== "HEAD") return response(null, 405, { Allow: "GET, HEAD" });
    // Pass validators through so unchanged icons can be answered with 304.
    const conditional = new Headers();
    for (const name of ["If-None-Match", "If-Modified-Since"]) {
      const value = request.headers.get(name);
      if (value) conditional.set(name, value);
    }
    const asset = await env.ASSETS.fetch(new Request(url.origin + path, { method: "GET", headers: conditional }));
    if (asset.status !== 200 && asset.status !== 304) return response(null, 404);
    const headers = new Headers(asset.headers);
    headers.set("Content-Type", iconPaths.get(path)!);
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Cache-Control", "public, max-age=86400");
    const empty = request.method === "HEAD" || asset.status === 304;
    return new Response(empty ? null : asset.body, { status: asset.status, headers });
  }
  if (path === stylePath && request.method === "GET" && (config || oauthConfig(env, request, url))) {
    return response(css, 200, { "Content-Type": "text/css; charset=utf-8" });
  }
  if (!config) return response("404", 404);
  const context: PageContext = { url, theme: requestTheme(request) };
  const post = request.method === "POST";
  const personal = path.startsWith("/@");
  if (post && !isSameOrigin(request, url.origin)) return response(null, 403);
  if (path === "/theme") {
    if (!post) return response(null, 405, { Allow: "POST" });
    const form = await readForm(request, 24576);
    if (!form) return response(null, 400);
    const theme = validTheme(form.get("theme")) ?? "light";
    const choice = cookieValue(request, themeChoice);
    const json = request.headers.get("Accept") === "application/json";
    if (json && form.get("source") === "browser") {
      return response(null, choice === theme ? 204 : 409);
    }
    const cookies = [cookie(themeCookie, theme, themeAge)];
    if (choice !== undefined) cookies.push(cookie(themeChoice));
    if (json) {
      const headers = new Headers();
      for (const value of cookies) headers.append("Set-Cookie", value);
      return response(null, 204, headers);
    }
    return redirect(safeNext(form.get("next"), 8192) ?? "/", cookies, 303);
  }
  if (path === "/auth/logout") {
    if (!post) return response(null, 405, { Allow: "POST" });
    const headers = new Headers();
    headers.append("Set-Cookie", cookie(sessionCookie));
    headers.append("Set-Cookie", cookie(loginCookie));
    return message("ログアウト | Karte", "<h1>ログアウトしました．</h1>", context, 200, headers);
  }
  const allowPost = path === "/onboarding" || personal;
  if (request.method !== "GET" && !(post && allowPost)) {
    return response(null, 405, { Allow: allowPost ? "GET, POST" : "GET" });
  }
  if (env.ASSETS && /^\/assets\/guide\/[a-z-]+\.webp$/.test(path)) {
    return env.ASSETS.fetch(url.origin + path);
  }
  if (path === landingStyle) return response(landingCss, 200, { "Content-Type": "text/css; charset=utf-8" });
  const script = scripts.get(path);
  if (script) return response(script, 200, { "Content-Type": "text/javascript; charset=utf-8" });
  if (path.startsWith("/assets/")) return response("404", 404);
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
      const user = await session(request, config);
      if (user) await setViewer(context, env, user).catch(() => undefined);
      return message("ログインできません | Karte", '<h1>ログインできませんでした．</h1><p><a class="button primary" href="/auth/login">もう一度試す</a></p>',
        context, 403, { "Set-Cookie": cookie(loginCookie) });
    }

    const sharedPage = path === "/" || path.startsWith("/doc/");
    const personalPage = allowPost || path === "/register";
    const guidePage = path === "/guide" || path === "/connect";
    const aboutPage = path === "/about";
    const user = await session(request, config);
    if (!sharedPage && !personalPage && !guidePage && !aboutPage) {
      if (!acceptsPage(request)) return response("404", 404);
      if (user) await setViewer(context, env, user).catch(() => undefined);
      return missingPage(context);
    }
    if (!user && personalPage) return redirect("/auth/login?next=" + encodeURIComponent(path + url.search));
    if (!user && sharedPage && path !== "/") {
      const next = loginNext(path + url.search)?.target;
      return redirect(next ? "/auth/login?next=" + encodeURIComponent(next) : "/auth/login");
    }
    if (path === "/register") return redirect("/onboarding");

    if (user) await setViewer(context, env, user);
    const handle = context.viewer?.handle;
    if (user && !user.shared && sharedPage) return redirect(personalPath(handle));
    const match = personal ? personalRoute.exec(path) : null;
    if (personal && (!handle || match?.[1] !== handle)) return missingPage(context);
    if (aboutPage) return landing(context);
    if (path === "/" && !user && env.BETA_HOST === undefined) return landing(context);
    if (guidePage || !user) return guide(context);
    if (path === "/onboarding") return await onboarding(request, env.DB, user.email, context);
    if (match && handle) {
      if (match[2] === "connect") return await personalConnect(request, env.DB, handle, user, context);
      if (match[2] === "ephy") return await ephyLink(request, env, handle, user, context);
      if (match[2] === "ephy/unlink") return await ephyUnlink(request, env.DB, handle, context);
      const revoke = !post && /^connect\/revoke\/([^/]+)$/.exec(match[2] ?? "");
      if (revoke) return await revokeConfirmation(env.DB, handle, revoke[1], context);
      return await personalWorkspace(request, env, handle, user.email, match[2] ?? "", context, body => markdown.render(body));
    }
    return await workspace(env, "web:" + user.email, context);
  } catch {
    return unavailable(context);
  }
}

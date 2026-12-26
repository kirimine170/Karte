import { activeKeys, findKey, issueKey, keyLimit, revokeKey } from "../personal-keys";
import { personalPath } from "../personal";
import { cookie, cookieValue } from "./auth";
import { copy, grokCopyLabel, issueKeyLabel, rawCopyLabel } from "./guide";
import { escape, formError, guidePath, invalidField, missingPage, page, redirect, response, tokyoTime, type PageContext } from "./layout";
import { readFormInput } from "./personal";

const labelLimit = 80;
const unreadable = "入力を読み取れませんでした．";
const keyApps = [["grok", "Grok Bot"], ["muse", "Muse"], ["codex", "Codex"], ["other", "その他"]] as const;
type KeyApp = (typeof keyApps)[number][0];
type IssueField = "ai" | "label" | "both";
const issueError = "issue-error";
const revokedCookie = "__Host-karte_revoked_";
const noticeId = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function decodeId(value: string) {
  try {
    return decodeURIComponent(value);
  } catch {
    return "";
  }
}

export async function revokeConfirmation(db: D1Database, handle: string, encodedId: string, context: PageContext) {
  const id = decodeId(encodedId);
  const key = id && await findKey(db, handle, id);
  if (!key || key.revoked_at !== null) return missingPage(context);

  const path = personalPath(handle) + "/connect";
  return page("AI 接続キーを無効にする | Karte Personal", `<main class="message">
<h1>AI 接続キーを無効にしますか？</h1>
<p>「${escape(key.label)}」 <code>${escape(key.token_prefix)}…</code></p>
<p>無効にしたキーでは接続できません．</p>
<form class="actions" action="${path}" method="post">
<input type="hidden" name="action" value="revoke">
<input type="hidden" name="id" value="${escape(id)}">
<button class="button danger">無効にする</button>
<a class="button secondary" href="${path}">やめる</a></form></main>`, context, { section: "keys" });
}

function issuedKey(key: string, app?: KeyApp) {
  const preferGrok = app === "grok" || app === undefined;
  const grok = `<button type="button" class="button ${preferGrok ? "primary" : "secondary"}" data-copy="ai-key" data-grok
data-copy-status="Bearer 付きの値をコピーしました．" hidden>${grokCopyLabel}</button>`;
  const raw = `<button type="button" class="button ${preferGrok ? "secondary" : "primary"}" data-copy="ai-key"
data-copy-status="キー本体をコピーしました（Bearer なし）．" hidden>${rawCopyLabel}</button>`;
  return `<section class="paper"><h2>AI 接続キーを発行しました</h2>
<p>キー全体を表示するのはこの画面だけです．今すぐコピーしてください．</p>
<div class="copy key-copy">
<div class="actions">${preferGrok ? grok + raw : raw + grok}</div>
<div role="status"></div>
<label for="ai-key">AI 接続キー（Bearer なし）</label>
<textarea id="ai-key" rows="2" readonly>${escape(key)}</textarea>
<p class="guide-hint">Grok Bot の「Value」にキー本体を貼る場合は，先頭に「Bearer」と半角スペースを付けます．</p>
</div></section>`;
}

export async function personalConnect(request: Request, db: D1Database, handle: string, user: { email: string; hosted: boolean },
  context: PageContext) {
  const home = personalPath(handle);
  const path = home + "/connect";
  const render = async (status = 200, { error, field, app, key, revoked, headers }:
    { error?: string; field?: IssueField; app?: KeyApp; key?: string; revoked?: string; headers?: HeadersInit } = {}) => {
    const selected = error ? app : undefined;
    const keys = await activeKeys(db, handle);
    const items = keys.map(row => `<li>
<strong>${escape(row.label)}</strong> <code>${escape(row.token_prefix)}…</code>
<dl class="meta"><div><dt>発行</dt><dd>${tokyoTime(row.created_at)}</dd></div>
<div><dt>最終使用</dt><dd>${row.last_used_at ? tokyoTime(row.last_used_at) : "未使用"}</dd></div></dl>
<a class="button danger" href="${path}/revoke/${encodeURIComponent(row.id)}" aria-label="無効にする（「${escape(row.label)}」，${escape(row.token_prefix)}…）">無効にする</a></li>`).join("");
    const issueForm = `<p>使う AI ごとにキーを作れます．使えるキーは ${keyLimit} 個までです．</p>
<form class="editor" action="${path}" method="post"${error && !field ? ` aria-describedby="${issueError}"` : ""}>
<input type="hidden" name="action" value="issue">
${formError(issueError, error)}
<label for="key-app">使う AI</label><select id="key-app" name="ai" required${invalidField(issueError, field === "ai" || field === "both")}>
<option value=""${selected === undefined ? " selected" : ""} disabled>選んでください</option>
${keyApps.map(([value, name]) => `<option value="${value}"${value === selected ? " selected" : ""}>${name}</option>`).join("\n")}</select>
<label for="label">名前（任意）</label><input id="label" name="label" maxlength="${labelLimit}" placeholder="例：Grok Bot / Muse / Codex"${invalidField(issueError, field === "label" || field === "both")}>
<div><button class="button primary">${issueKeyLabel}</button></div></form>`;
    const notice = revoked === undefined ? "" : `<p class="save-notice" role="status">「${escape(revoked)}」を無効にしました．</p>`;
    return page("AI 接続キー | Karte Personal", `<main class="guide">${key ? issuedKey(key, app) : ""}
<section class="paper"><h1>AI 接続キー</h1>
${notice}<p>AI に自分のノートを読んだり書いたりしてもらうための設定です．</p>
${copy("personal-url", "接続先 URL", context.url.origin + home + "/mcp")}
<p>ChatGPT と Claude は，この URL と Google ログインだけでつながります．AI 接続キーの発行は不要です．</p>
<p><a href="/guide?ai=chatgpt">ChatGPT の設定</a> · <a href="/guide?ai=claude">Claude の設定</a> · <a href="/guide?ai=grok">Grok Bot の設定</a> · <a href="/guide?ai=muse">Muse の設定</a></p>
<p><a href="${home}/ephy">ephy と連携する（同一メールアドレスで確認）</a></p>
${key && !error ? `<details class="issue-options"><summary>別のキーを発行する</summary>${issueForm}</details>`
    : `<h3>新しいキーを発行する</h3>${issueForm}`}
<h3>使えるキー（${keys.length} / ${keyLimit}）</h3>
<p>日時は日本時間です．無効にしたキーでは接続できません．</p>
${items ? `<ul class="keys">${items}</ul>` : "<p>まだキーはありません．</p>"}</section></main>`,
      context, { status, headers, section: "keys", script: guidePath });
  };

  if (request.method === "GET") {
    const notice = context.url.searchParams.get("revoked");
    if (!notice || !noticeId.test(notice)) return render();
    const name = revokedCookie + notice;
    const value = cookieValue(request, name);
    if (!value) return render();
    const id = decodeId(value);
    const key = id ? await findKey(db, handle, id) : null;
    if (!key?.revoked_at) return render();
    return render(200, {
      revoked: key.label,
      headers: { "Set-Cookie": cookie(name) },
    });
  }
  if (request.method !== "POST") return response(null, 405, { Allow: "GET, POST" });
  const input = await readFormInput(request, 4096);
  if (!input) return render(400, { error: unreadable, field: "both" });
  const { form, valid } = input;
  const choices = form.getAll("ai");
  const app = choices.length === 1 ? keyApps.find(([value]) => value === choices[0])?.[0] : undefined;
  if (!valid || form.getAll("action").length !== 1 ||
      form.getAll("id").length > 1 || form.getAll("label").length > 1) {
    return render(400, { error: unreadable, field: "both", app });
  }
  const action = form.get("action");
  if (action === "issue") {
    if (choices.length && app === undefined) {
      return render(400, { error: "使う AI を選び直してください．", field: "ai" });
    }
    const rawLabel = form.get("label") ?? "";
    if (/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(rawLabel)) {
      return render(400, { error: "名前に使えない文字が入っています．", field: "label", app });
    }
    const label = rawLabel.trim();
    if (label.length > labelLimit) return render(400, { error: "名前は80文字までです．", field: "label", app });
    const key = await issueKey(db, handle, user.email, user.hosted, label || "名前なし");
    return key ? render(200, { key, app })
      : render(409, { error: `使えるキーは ${keyLimit} 個までです．使わないキーを無効にしてから発行してください．`, app });
  }
  if (action === "revoke") {
    const id = form.get("id");
    if (id) {
      const result = await revokeKey(db, handle, id);
      if (!result.meta.changes) return missingPage(context);
      const notice = crypto.randomUUID();
      return redirect(`${path}?revoked=${notice}`, [cookie(revokedCookie + notice, encodeURIComponent(id), 60)], 303);
    }
  }
  return render(400, { error: unreadable, app });
}

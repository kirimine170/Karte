import { activeKeys, issueKey, keyLimit, revokeKey } from "../personal-keys";
import { personalPath } from "../personal";
import { copy, grokCopyLabel } from "./guide";
import { escape, formError, guidePath, invalidField, missingPage, page, redirect, response, type PageContext } from "./layout";
import { readFormInput } from "./personal";

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});
const labelLimit = 80;
const unreadable = "入力を読み取れませんでした．";
const keyApps = [["grok", "Grok Bot"], ["muse", "Muse"], ["codex", "Codex"], ["other", "その他"]] as const;
type KeyApp = (typeof keyApps)[number][0];
type IssueField = "ai" | "label" | "both";
const issueError = "issue-error";

function time(date: string) {
  return `<time datetime="${escape(date)}">${dateFormat.format(new Date(date))}</time>`;
}

function issuedKey(key: string, app?: KeyApp) {
  const preferGrok = app === "grok" || app === undefined;
  const grok = `<button type="button" class="button ${preferGrok ? "primary" : "secondary"}" data-copy="ai-key" data-grok
data-copy-status="Bearer 付きの値をコピーしました．" hidden>${grokCopyLabel}</button>`;
  const raw = `<button type="button" class="button ${preferGrok ? "secondary" : "primary"}" data-copy="ai-key"
data-copy-status="キー本体をコピーしました（Bearer なし）．" hidden>キー本体のみコピー（Muse / Codex など）</button>`;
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
  const render = async (status = 200, { error, field, app, key }:
    { error?: string; field?: IssueField; app?: KeyApp; key?: string } = {}) => {
    const selected = error ? app : undefined;
    const keys = await activeKeys(db, handle);
    const items = keys.map(row => `<li>
<strong>${escape(row.label)}</strong> <code>${escape(row.token_prefix)}…</code>
<dl class="meta"><div><dt>発行</dt><dd>${time(row.created_at)}</dd></div>
<div><dt>最終使用</dt><dd>${row.last_used_at ? time(row.last_used_at) : "未使用"}</dd></div></dl>
<form action="${path}" method="post"><input type="hidden" name="action" value="revoke">
<input type="hidden" name="id" value="${escape(row.id)}">
<button class="button danger">無効にする</button></form></li>`).join("");
    return page("AI 接続キー | Karte", `<main class="guide">${key ? issuedKey(key, app) : ""}
<section class="paper"><h1>AI 接続キー</h1>
<p>AI に自分のノートを読んだり書いたりしてもらうための設定です．</p>
${copy("personal-url", "接続先 URL", context.url.origin + home + "/mcp")}
<p>ChatGPT と Claude は，この URL と Google ログインだけでつながります．AI 接続キーの発行は不要です．</p>
<p><a href="/guide?ai=chatgpt">ChatGPT の設定</a> · <a href="/guide?ai=claude">Claude の設定</a> · <a href="/guide?ai=grok">Grok Bot の設定</a> · <a href="/guide?ai=muse">Muse の設定</a></p>
<h3>新しいキーを発行する</h3>
<p>使う AI ごとにキーを作れます．使えるキーは ${keyLimit} 個までです．</p>
<form class="editor" action="${path}" method="post"${error && !field ? ` aria-describedby="${issueError}"` : ""}>
<input type="hidden" name="action" value="issue">
${formError(issueError, error)}
<label for="key-app">使う AI</label><select id="key-app" name="ai" required${invalidField(issueError, field === "ai" || field === "both")}>
<option value=""${selected === undefined ? " selected" : ""} disabled>選んでください</option>
${keyApps.map(([value, name]) => `<option value="${value}"${value === selected ? " selected" : ""}>${name}</option>`).join("\n")}</select>
<label for="label">名前（任意）</label><input id="label" name="label" maxlength="${labelLimit}" placeholder="Grok Bot / Muse"${invalidField(issueError, field === "label" || field === "both")}>
<div><button class="button primary">AI 接続キーを発行する</button></div></form>
<h3>使えるキー（${keys.length} / ${keyLimit}）</h3>
<p>日時は日本時間です．無効にしたキーでは接続できません．</p>
${items ? `<ul class="keys">${items}</ul>` : "<p>まだキーはありません．</p>"}</section></main>`,
      context, { status, section: "keys", script: guidePath });
  };

  if (request.method === "GET") return render();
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
      : render(409, { error: "使えるキーは5個までです．使わないキーを無効にしてから発行してください．", app });
  }
  if (action === "revoke") {
    const id = form.get("id");
    if (id) {
      const result = await revokeKey(db, handle, id);
      if (result.meta.changes) return redirect(path, [], 303);
      return missingPage(context);
    }
  }
  return render(400, { error: unreadable, app });
}

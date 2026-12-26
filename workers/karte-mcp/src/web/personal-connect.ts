import { activeKeys, issueKey, keyLimit, revokeKey } from "../personal-keys";
import { personalPath } from "../personal";
import { copy } from "./guide";
import { escape, guidePath, page, redirect, response, type Theme } from "./layout";
import { readForm } from "./personal";

const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});
const labelLimit = 80;

function time(date: string) {
  return `<time datetime="${escape(date)}">${dateFormat.format(new Date(date))}</time>`;
}

export async function personalConnect(request: Request, db: D1Database, url: URL, handle: string, user: { email: string; hosted: boolean },
  theme: Theme, navigation: string) {
  const home = personalPath(handle);
  const path = home + "/connect";
  const render = async (status = 200, error?: string, key?: string) => {
    const keys = await activeKeys(db, handle);
    const items = keys.map(row => `<li>
<strong>${escape(row.label)}</strong> <code>${escape(row.token_prefix)}…</code>
<dl class="meta"><div><dt>発行</dt><dd>${time(row.created_at)}</dd></div>
<div><dt>最終使用</dt><dd>${row.last_used_at ? time(row.last_used_at) : "未使用"}</dd></div></dl>
<form action="${path}" method="post"><input type="hidden" name="action" value="revoke">
<input type="hidden" name="id" value="${escape(row.id)}">
<button class="secondary">無効にする</button></form></li>`).join("");
    const issued = key ? `<section class="paper"><h2>AI 接続キーを発行しました</h2>
<p>キー全体を表示するのはこの画面だけです．今すぐコピーしてください．</p>
${copy("ai-key", "AI 接続キー", key, 2, true)}
<p>Grok Bot の「HTTP headers」には「Grok Bot 用にコピー」でコピーした値を使います．</p></section>` : "";
    return page("AI 接続キー | Karte", `<main class="guide">${issued}
<section class="paper"><h1>AI 接続キー</h1>
<p>AI に自分のノートを読んだり書いたりしてもらうための設定です．</p>
${copy("personal-url", "接続先 URL", url.origin + home + "/mcp")}
<p>ChatGPT と Claude は，この URL と Google ログインだけでつながります．AI 接続キーの発行は不要です．</p>
<p><a href="/guide?ai=chatgpt">ChatGPT の設定</a> · <a href="/guide?ai=claude">Claude の設定</a> · <a href="/guide?ai=grok">Grok Bot の設定</a> · <a href="/guide?ai=muse">Muse の設定</a></p>
<h3>新しいキーを発行する</h3>
<p>使う AI ごとにキーを作れます．使えるキーは ${keyLimit} 個までです．</p>
${error ? `<p role="alert">${escape(error)}</p>` : ""}
<form class="editor" action="${path}" method="post"><input type="hidden" name="action" value="issue">
<label for="label">名前（任意）</label><input id="label" name="label" maxlength="${labelLimit}" placeholder="Grok Bot / Muse">
<div><button>AI 接続キーを発行する</button></div></form>
<h3>使えるキー（${keys.length} / ${keyLimit}）</h3>
<p>日時は日本時間です．無効にしたキーでは接続できません．</p>
${items ? `<ul class="keys">${items}</ul>` : "<p>まだキーはありません．</p>"}</section></main>`,
      theme, status, url, undefined, guidePath, navigation + `<a href="${home}">自分の Karte</a>`);
  };

  if (request.method === "GET") return render();
  if (request.method !== "POST") return response(null, 405, { Allow: "GET, POST" });
  const form = await readForm(request, 4096);
  if (!form || form.getAll("action").length !== 1 ||
      form.getAll("id").length > 1 || form.getAll("label").length > 1) {
    return render(400, "入力を読み取れませんでした．");
  }
  const action = form.get("action");
  if (action === "issue") {
    const rawLabel = form.get("label") ?? "";
    if (/[\p{Cc}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(rawLabel)) {
      return render(400, "名前に使えない文字が入っています．");
    }
    const label = rawLabel.trim();
    if (label.length > labelLimit) return render(400, "名前は80文字までです．");
    const key = await issueKey(db, handle, user.email, user.hosted, label || "名前なし");
    return key ? render(200, undefined, key) : render(409, "使えるキーは5個までです．使わないキーを無効にしてから発行してください．");
  }
  if (action === "revoke") {
    const id = form.get("id");
    if (id) {
      const result = await revokeKey(db, handle, id);
      if (result.meta.changes) return redirect(path, [], 303);
      return render(404, "キーが見つかりません．");
    }
  }
  return render(400, "入力を読み取れませんでした．");
}

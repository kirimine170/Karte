import { activeEphyLink, issueEphyLink, revokeEphyLink } from "../ephy-links";
import { personalPath } from "../personal";
import type { Env } from "../shared";
import { cookie, cookieValue } from "./auth";
import { copy } from "./guide";
import { escape, formError, guidePath, missingPage, page, redirect, tokyoTime, type PageContext } from "./layout";
import { readForm } from "./personal";

const unreadable = "入力を読み取れませんでした．";

function ephyOrigin(value?: string) {
  if (!value || !/^https:\/\/[^/?#@\\\s\p{Cc}]+\/?$/iu.test(value)) return;
  try {
    return new URL(value).origin;
  } catch {
    return;
  }
}

function emailError(values: string[], email: string) {
  if (values.length > 1) return "ephy のメールアドレスは1つだけ指定してください．";
  const [value] = values;
  if (value !== undefined && value.toLowerCase() !== email) {
    return value
      ? `ephy のメールアドレス（${value}）が Karte Personal のメールアドレス（${email}）と一致しません．同じメールアドレスでログインしてください．`
      : "ephy のメールアドレスが空です．Karte Personal と同じメールアドレスでログインしてください．";
  }
}

const unlinkedCookie = (handle: string) => "__Host-karte_ephy_unlinked_" + handle;

export async function ephyLink(request: Request, env: Env, handle: string, user: { email: string; hosted: boolean }, context: PageContext) {
  const home = personalPath(handle);
  const path = home + "/ephy";
  const email = user.email.toLowerCase();
  const currentLink = () => activeEphyLink(env.DB, handle);
  const name = unlinkedCookie(handle);
  const unlinked = request.method === "GET" && cookieValue(request, name) === "1";
  const render = (link: Awaited<ReturnType<typeof currentLink>>, status = 200, error?: string, token?: string) => {
    const matches = link?.ephy_email === email;
    const target = matches ? ephyOrigin(env.EPHY_ORIGIN) : undefined;
    const confirmation = `<p>同じメールアドレス（${escape(email)}）で ephy と Karte Personal（${escape(home)}）を連携しますか？</p>
<p>連携すると，ephy は自分のノートを読んだり書いたりできます．</p>
<form action="${path}" method="post"><input type="hidden" name="ephy_email" value="${escape(email)}">
<button class="button primary">同じメールアドレスで連携する</button></form>`;
    const details = link && `<h2>${matches ? "連携中" : "連携を利用できません"}</h2>
${matches ? "" : "<p>Karte Personal のメールアドレスが変わりました．いったん解除してから，連携し直してください．</p>"}
<dl class="meta ephy-details"><div><dt>連携メールアドレス</dt><dd>${escape(link.ephy_email)}</dd></div>
<div><dt>連携日時（日本時間）</dt><dd>${tokyoTime(link.created_at)}</dd></div>
<div><dt>最終利用日時（日本時間）</dt><dd>${link.last_used_at ? tokyoTime(link.last_used_at) : "未使用"}</dd></div>
<div><dt>トークンの先頭</dt><dd><code>${escape(link.token_prefix)}…</code></dd></div></dl>
<div class="actions">${target ? `<a class="button primary" href="${escape(target)}/" rel="noreferrer">ephy にお願いする</a>` : ""}
<a class="button danger" href="${path}/unlink">連携を解除する</a></div>`;
    const issued = token ? `<p class="save-notice" role="status">連携トークンを発行しました．</p>
<p>トークンをコピーして ephy に渡してください．画面を閉じると再表示できません．</p>
${copy("ephy-token", "ephy 連携トークン", token)}` : "";
    const notice = unlinked ? '<p class="save-notice" role="status">ephy との連携を解除しました．</p>' : "";
    return page("ephy と連携 | Karte Personal", `<main class="guide"><section class="paper">
<h1>ephy と連携</h1>
${notice}${formError("ephy-error", error)}${issued}${details ?? (error ? "" : confirmation)}
<p><a href="${home}/connect">AI 接続キーへ戻る</a></p></section></main>`, context, {
      status, section: "keys", script: token ? guidePath : undefined, next: path,
      headers: unlinked ? { "Set-Cookie": cookie(name) } : undefined,
    });
  };

  const queryError = emailError(context.url.searchParams.getAll("ephy_email"), email);
  if (queryError) return render(await currentLink(), 400, queryError);
  if (request.method === "GET") return render(await currentLink());
  const values = (await readForm(request, 4096))?.getAll("ephy_email");
  if (!values?.length) return render(await currentLink(), 400, unreadable);
  const error = emailError(values, email);
  if (error) return render(await currentLink(), 400, error);
  const issued = await issueEphyLink(env.DB, handle, user);
  if (issued) return render(issued.link, 200, undefined, issued.token);
  const linked = await currentLink();
  if (linked) return render(linked);
  return render(null, 409, "連携の状態が変わりました．画面を開き直して，もう一度お試しください．");
}

export async function ephyUnlink(request: Request, db: D1Database, handle: string, context: PageContext) {
  const path = personalPath(handle) + "/ephy";
  if (request.method === "POST") {
    const ids = (await readForm(request, 4096))?.getAll("id");
    if (ids?.length !== 1 || !ids[0]) return missingPage(context);
    const result = await revokeEphyLink(db, handle, ids[0]);
    return result.meta.changes ? redirect(path, [cookie(unlinkedCookie(handle), "1", 60)], 303) : missingPage(context);
  }

  const link = await activeEphyLink(db, handle);
  if (!link) return missingPage(context);
  return page("ephy との連携を解除する | Karte Personal", `<main class="message">
<h1>ephy との連携を解除しますか？</h1>
<p>連携メールアドレスは ${escape(link.ephy_email)} です．</p>
<p>解除すると，ephy はこのトークンでノートにアクセスできなくなります．</p>
<form class="actions" action="${path}/unlink" method="post">
<input type="hidden" name="id" value="${escape(link.id)}">
<button class="button danger">連携を解除する</button>
<a class="button secondary" href="${path}">やめる</a></form></main>`, context, { section: "keys" });
}

import type { Env } from "../shared";
import { syncHealth } from "../sync/health";
import { escape, page, type PageContext } from "./layout";

const queryLimit = 200;
const dateFormat = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});

function time(value: string | null) {
  const date = value ? Date.parse(value) : NaN;
  return value && Number.isFinite(date)
    ? `<time datetime="${escape(value)}">${escape(dateFormat.format(date))}</time>` : "—";
}

type Totals = { users: number; notes: number; keys: number; shared: number };
type Member = {
  handle: string;
  email: string;
  created_at: string;
  notes: number;
  keys: number;
  last_used_at: string | null;
};

export async function admin(env: Env, context: PageContext) {
  const { url } = context;
  const query = (url.searchParams.get("q") ?? "").trim().slice(0, queryLimit);
  const location = new URL("/admin", url);
  if (query) location.searchParams.set("q", query);
  const pattern = "%" + query.replace(/[!%_]/g, char => "!" + char) + "%";
  const [totals, members, sync] = await Promise.all([
    env.DB.prepare(`SELECT
      (SELECT count(*) FROM personal_users) AS users,
      (SELECT count(*) FROM personal_docs) AS notes,
      (SELECT count(*) FROM personal_mcp_tokens WHERE revoked_at IS NULL) AS keys,
      (SELECT count(*) FROM docs) AS shared`).first<Totals>(),
    env.DB.prepare(`SELECT u.handle, u.email, u.created_at,
      coalesce(d.notes, 0) AS notes, coalesce(k.keys, 0) AS keys, k.last_used_at
      FROM personal_users u
      LEFT JOIN (SELECT owner_handle, count(*) AS notes FROM personal_docs GROUP BY owner_handle) d
        ON d.owner_handle = u.handle
      LEFT JOIN (SELECT owner_handle, count(*) FILTER (WHERE revoked_at IS NULL) AS keys,
        max(last_used_at) AS last_used_at FROM personal_mcp_tokens GROUP BY owner_handle) k
        ON k.owner_handle = u.handle
      WHERE u.handle LIKE ?1 ESCAPE '!' OR u.email LIKE ?1 ESCAPE '!'
      ORDER BY u.created_at DESC, u.handle ASC`).bind(pattern).all<Member>(),
    syncHealth(env.DB),
  ]);
  if (!totals) throw new Error("Missing admin totals");

  const fields = [
    ["登録済み ID（Google OAuth 未確認アプリの上限）", `${totals.users} / 100`],
    ["個人ノート", String(totals.notes)],
    ["有効な個人 AI キー", String(totals.keys)],
    ["共有文書", String(totals.shared)],
    ["登録方法", env.PERSONAL_OPEN_SIGNUP === "on" ? "オープン登録" : "招待制"],
  ];
  const status = sync.ok === null ? "不明" : sync.ok ? "正常" : "エラー";
  const rows = members.results.map(member => `<tr>
<th scope="row">@${escape(member.handle)}</th><td>${escape(member.email)}</td>
<td>${time(member.created_at)}</td><td>${member.notes}</td><td>${member.keys}</td><td>${time(member.last_used_at)}</td>
</tr>`).join("");

  return page("管理 | Karte", `<main class="admin">
<h1>管理</h1>
<section aria-labelledby="summary-title"><h2 id="summary-title">利用状況</h2>
<dl class="summary">${fields.map(([label, value]) => `<div><dt>${label}</dt><dd>${escape(value)}</dd></div>`).join("")}
<div><dt>共有 Drive の同期</dt><dd>${status}<br>最終同期 ${time(sync.lastSyncAt)}（JST）</dd></div></dl></section>
<section class="paper" aria-labelledby="members-title"><h2 id="members-title">登録済みユーザー</h2>
<form action="/admin" method="get" role="search"><label for="q">個人 ID またはメールアドレス</label>
<div class="search"><input id="q" name="q" type="search" maxlength="${queryLimit}" value="${escape(query)}"><button class="button secondary">検索</button></div></form>
<p class="search-summary">${query ? "検索結果 " : ""}${members.results.length} 件${query ? ' <a href="/admin">検索をクリア</a>' : ""}</p>
${rows ? `<div class="table-scroll" tabindex="0" role="region" aria-label="登録済みユーザーの一覧"><table>
<thead><tr><th scope="col">個人 ID</th><th scope="col">メールアドレス</th><th scope="col">登録日時（JST）</th>
<th scope="col">個人ノート</th><th scope="col">有効なキー</th><th scope="col">キーの最終利用（JST）</th></tr></thead>
<tbody>${rows}</tbody></table></div>` : "<p>該当するユーザーはいません．</p>"}
</section></main>`, context, { section: "admin", next: location.pathname + location.search });
}

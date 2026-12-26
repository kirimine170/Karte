import { escape, page, personalLink, type Theme } from "./layout";

const apps = [
  ["chatgpt", "ChatGPT", "設定の「アプリ」で開発者モードを開き，アプリを作成します．名前に Karte，接続先にコピーした URL を入力し，Google でログインします．"],
  ["claude", "Claude", "「カスタマイズ」から「コネクタ」を開き，カスタムコネクタを追加します．名前に Karte，接続先にコピーした URL を入力し，「接続」を押して Google でログインします．"],
  ["grok", "Grok Bot", "Grok Bot の設定で Karte の接続先にコピーした URL を貼り付けます．管理者から案内された接続キーを入力し，保存します．"],
  ["muse", "Muse", "Muse の設定で Karte の接続を追加します．コピーした URL と，管理者から案内された接続キーを入力し，保存します．"],
] as const;

export const guidePath = "/assets/guide.js";
export const guideScript = `
const guide = document.querySelector(".guide");
const links = Array.from(guide.querySelectorAll("[data-ai]"));
function show(ai) {
  for (const link of links) {
    const active = link.dataset.ai === ai;
    const panel = document.getElementById("ai-" + link.dataset.ai);
    panel.hidden = !active;
    if (active) link.setAttribute("aria-current", "true");
    else link.removeAttribute("aria-current");
  }
}
for (const link of links) {
  link.addEventListener("click", event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, "", link.href);
    show(link.dataset.ai);
  });
}
window.addEventListener("popstate", () => {
  const ai = new URL(location.href).searchParams.get("ai");
  show(links.some(link => link.dataset.ai === ai) ? ai : "chatgpt");
});
for (const button of guide.querySelectorAll("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const source = document.getElementById(button.dataset.copy);
    const status = document.getElementById("copy-status");
    try {
      await navigator.clipboard.writeText(source.value);
      status.textContent = "コピーしました．";
    } catch {
      source.select();
      status.textContent = "選んだ文字をコピーしてください．";
    }
  });
}
`;

export function guide(url: URL, theme: Theme, user?: { shared: boolean }, handle?: string) {
  const selected = apps.find(([key]) => key === url.searchParams.get("ai"))?.[0] ?? "chatgpt";
  const login = '<a class="button primary" href="/auth/login">Google でログインしてはじめる</a>';
  const cta = user ? personalLink(handle, true) + (user.shared ? '<a class="button" href="/">共有 Karte を開く</a>' : "") : login;
  const copy = (key: string, label: string, value: string) => `<div class="copy"><label for="${key}">${label}</label>
<div class="search"><input id="${key}" readonly value="${escape(value)}">
<button type="button" data-copy="${key}" aria-label="${label}をコピー" hidden>コピー</button></div></div>`;

  return page("Karte | AI 接続ガイド", `<main class="guide">
<section class="paper"><h1>Karte</h1>
<p>Karte はメモや資料をまとめて管理し，普段使う AI から探したり記録したりできるノートです．</p>
<p>このページの接続先では，共有 Karte の資料を使えます．</p>
<div class="actions">${cta}</div></section>
<section class="paper"><h2>AI とつなぐ</h2>
<nav class="actions" aria-label="使う AI を選ぶ">${apps.map(([key, name]) =>
    `<a class="button" data-ai="${key}" href="?ai=${key}"${key === selected ? ' aria-current="true"' : ""}>${name}</a>`).join("")}</nav>
<h3>① 接続先をコピー</h3>
${copy("mcp-url", "接続先 URL", url.origin + "/mcp")}
${copy("test-prompt", "試すときの質問", "Karte で最近の資料を検索して，タイトルを3件教えてください．")}
<p id="copy-status" role="status"></p>
<h3>② AI の設定画面でつなぐ</h3>
${apps.map(([key, name, instructions]) => `<p id="ai-${key}"${key === selected ? "" : " hidden"}><strong>${name}</strong>　${instructions}</p>`).join("")}
<h3>③ 接続テストをする</h3>
<p>上の質問を AI のチャットに貼り付けて送ります．Karte の資料をもとに答えが返れば，接続できています．</p>
</section></main>`, theme, 200, url, undefined, guidePath, user ? personalLink(handle) + (user.shared ? '<a href="/">共有 Karte</a>' : "") : undefined);
}

import { personalPath } from "../personal";
import { escape, guidePath, page, personalLink, type Theme } from "./layout";

const apps = [
  ["chatgpt", "ChatGPT"], ["claude", "Claude"], ["grok", "Grok Bot"], ["muse", "Muse"],
] as const;

function screenshot(name: string, width: number, height: number, alt: string) {
  const src = `/assets/guide/${name}.webp`;
  return `<a class="guide-shot" href="${src}" target="_blank" rel="noopener noreferrer" aria-label="${escape(alt)}を別タブで拡大">
<img src="${src}" width="${width}" height="${height}" alt="${escape(alt)}" loading="lazy" decoding="async"></a>`;
}

export function copy(key: string, label: string, value: string, rows = 2, grok = false) {
  return `<div class="copy"><label for="${key}">${label}</label>
<div class="search"><textarea id="${key}" rows="${rows}" readonly>${escape(value)}</textarea>
<button type="button" data-copy="${key}" aria-label="${label}をコピー" hidden>コピー</button></div>
${grok ? `<button type="button" data-copy="${key}" data-grok hidden>Grok Bot 用にコピー</button>` : ""}
<span role="status"></span></div>`;
}

function instructions(endpoint: string, personal: boolean) {
  return {
    chatgpt: `<h4>ChatGPT で追加メニューを開く</h4>
<p>「Plugins」右上の「Add」か「＋」を押し，<strong>Add custom MCP server</strong> を選びます．</p>
${screenshot("chatgpt-add", 1256, 389, "ChatGPT の Add メニューの一番下にある Add custom MCP server")}
<div class="guide-form"><div>
<h4>Karte を登録する</h4>
<dl><dt>Name</dt><dd>Karte</dd>
<dt>Server URL</dt><dd>①でコピーした URL</dd>
<dt>Authentication</dt><dd>画像と同じ設定を選びます．</dd></dl>
<p>接続先と注意事項を確認し，同意する場合は「I understand and want to continue」にチェックを入れ，<strong>Create as a plugin</strong> を押します．</p>
</div>${screenshot("chatgpt-new", 1166, 1505, "ChatGPT の名前と接続先の入力例と，画面下部の確認欄")}</div>
<h4>Google でログインする</h4>
<p>ChatGPT に読み取りを許可する画面で「Google でログイン」を押し，招待を受けたアカウントを選びます．新しいチャットで Karte を選択します．</p>
${screenshot("chatgpt-login", 700, 98, "ChatGPT に Karte の読み取りを許可する画面")}`,

    claude: `<h4>Claude に Karte を追加する</h4>
<p>「Plugins」→「Add」→「Add custom connector」を選びます．「Server URL」に①の URL を貼り付け，「Continue」を押します．名前は <strong>Karte</strong>，登録方法は「Automatic registration」を選びます．</p>
<p>「Add」で追加し，Karte の右端にある <strong>Connect</strong> を押します．</p>
${screenshot("claude-before", 1669, 89, "Claude の接続前の Karte と右端の Connect ボタン")}
<h4>Google でログインする</h4>
<p>Claude に読み取りを許可する画面で，戻り先が claude.ai であることを確認します．「Google でログイン」を押し，招待を受けたアカウントを選びます．</p>
${screenshot("claude-login", 1340, 262, "Claude の読み取り許可とログイン後の戻り先")}
<h4>接続できたことを確認する</h4>
<p>Claude に戻り，Karte の右側に <strong>Connected</strong> と表示されたら，「Show details」で検索（karte_search）と読み取り（karte_read）を確認します．</p>
${screenshot("claude-after", 1667, 143, "Claude で Karte が Connected になった状態")}
${screenshot("claude-tools", 1667, 85, "Karte の読み取り専用ツール一覧")}`,

    grok: `<h4>Grok Bot に接続先を追加する</h4>
<p>デスクトップ版の「Connect apps」から <strong>Add a custom connector</strong> を選びます．「Name」は Karte，「Type」は Remote HTTPS にし，「Server URL」に①の URL を貼り付けます．</p>
${screenshot("grok", 1755, 1012, "Grok Bot の接続設定と，HTTP headers の左右の入力欄")}
<h4>接続キーを入力して保存する</h4>
<p>「HTTP headers」の左に <strong>Authorization</strong> と入力します．${personal ? '接続キーの画面で「Grok Bot 用にコピー」を押し，右の「Value」に貼り付けます．' :
  '右の「Value」には管理者から受け取った Grok Bot 用の認証値を，先頭の英字と半角スペースを含めて貼り付けます．'}「Client ID」は空欄です．</p>
<p>接続キーは URL やチャットに書かないでください．「Add plugin」で保存し，使う Bot で Karte を選びます．</p>`,

    muse: `<h4>Muse のチャットで登録を依頼する</h4>
<p>下の依頼文には①の URL が入っています．このままコピーして Muse に送ります．<strong>チャットに接続キーは書かないでください．</strong></p>
${copy("muse-prompt", "Muse に送る依頼文", `Karte というカスタムコネクターを作ってください．接続先は ${endpoint} です．リモート MCP で，${personal ? "自分のノートを検索し，読んだり書いたりします．" : "検索と読み取りだけに使います．"}接続キーをチャットに書かずに済むよう，認証情報の専用入力欄を表示してください．`, 6)}
${screenshot("muse-new", 1577, 235, "Muse にコネクターの作成を依頼する送信前の入力例")}
<h4>専用の入力欄で接続する</h4>
<p>接続先を確認し，専用の入力欄に Muse 用の接続キーを入れます．入力欄が出ない場合は，そこで止めて管理者に相談してください．</p>
<p>「Settings」→「Connectors」→「Connected」に <strong>Karte</strong> が表示されたら，接続テストに進みます．</p>
${screenshot("muse", 1512, 478, "Muse の Connected 一覧に表示された Karte")}`,
  };
}

export const guideScript = `
const guide = document.querySelector(".guide");
const links = Array.from(guide.querySelectorAll("[data-ai]"));
function show(ai) {
  const personal = guide.querySelector("[data-personal-url]");
  if (personal) {
    personal.hidden = ai !== "grok" && ai !== "muse";
    guide.querySelector("[data-shared-url]").hidden = !personal.hidden;
  }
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
if (links.length) window.addEventListener("popstate", () => {
  const ai = new URL(location.href).searchParams.get("ai");
  show(links.some(link => link.dataset.ai === ai) ? ai : "chatgpt");
});
for (const button of guide.querySelectorAll("[data-copy]")) {
  button.hidden = false;
  button.addEventListener("click", async () => {
    const source = document.getElementById(button.dataset.copy);
    const status = button.closest(".copy").querySelector('[role="status"]');
    const grok = button.hasAttribute("data-grok");
    try {
      await navigator.clipboard.writeText(grok ? "Bearer " + source.value : source.value);
      status.textContent = "コピーしました．";
    } catch {
      if (!grok) source.select();
      status.textContent = grok ? "コピーできませんでした．ブラウザーでコピーを許可してください．" : "選んだ文字をコピーしてください．";
    }
  });
}
`;

export function guide(url: URL, theme: Theme, user?: { shared: boolean }, handle?: string, adminNav = "") {
  const selected = apps.find(([key]) => key === url.searchParams.get("ai"))?.[0] ?? "chatgpt";
  const login = '<a class="button primary" href="/auth/login">Google でログインしてはじめる</a>';
  const home = user && handle ? personalPath(handle) : undefined;
  const keyLink = home ? `<a class="button" href="${home}/connect">AI 接続キーを発行・管理する</a>` : "";
  const cta = user ? personalLink(handle, true) + keyLink +
    (user.shared ? '<a class="button" href="/">共有 Karte を開く</a>' : "") : login;
  const endpoint = url.origin + "/mcp";
  const personalEndpoint = home ? url.origin + home + "/mcp" : undefined;
  const personal = Boolean(personalEndpoint && (selected === "grok" || selected === "muse"));
  const panels = instructions(personalEndpoint ?? endpoint, Boolean(home));

  return page("Karte | AI 接続ガイド", `<main class="guide">
<section class="paper"><h1>Karte</h1>
<p>Karte はメモや資料をまとめて管理し，普段使う AI から探したり記録したりできるノートです．</p>
<p>${home ? "Grok Bot と Muse は自分のノートに接続できます．ChatGPT と Claude は共有 Karte に接続します．" :
    "このページの接続先では，共有 Karte の資料を使えます．"}</p>
<div class="actions">${cta}</div></section>
<section class="paper"><h2>AI とつなぐ</h2>
<nav class="actions" aria-label="使う AI を選ぶ">${apps.map(([key, name]) =>
    `<a class="button" data-ai="${key}" href="?ai=${key}"${key === selected ? ' aria-current="true"' : ""}>${name}</a>`).join("")}</nav>
<h3>① 接続先をコピー</h3>
${personalEndpoint ? `<div data-shared-url${personal ? " hidden" : ""}>${copy("mcp-url", "接続先 URL", endpoint)}</div>
<div data-personal-url${personal ? "" : " hidden"}>${copy("personal-url", "接続先 URL", personalEndpoint)}</div>` : copy("mcp-url", "接続先 URL", endpoint)}
<h3>② AI の設定画面でつなぐ</h3>
<p class="guide-hint">画像内の URL は例です．①の URL を使ってください．画像は別タブで拡大できます．</p>
${apps.map(([key]) => `<div id="ai-${key}"${key === selected ? "" : " hidden"}>${panels[key]}</div>`).join("")}
<h3>③ 接続テストをする</h3>
${copy("test-prompt", "試すときの質問", "Karte で最近の記録を探して，タイトルを3件まで教えてください．")}
<p>この質問を AI のチャットに貼り付けて送ります．Karte の記録をもとに答えが返れば，接続できています．</p>
</section></main>`, theme, 200, url, undefined, guidePath, user ? personalLink(handle) + (user.shared ? '<a href="/">共有 Karte</a>' : "") + adminNav : undefined);
}

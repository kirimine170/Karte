import { personalPath } from "../personal";
import { escape, guidePath, page, type PageContext } from "./layout";

const apps = [
  ["chatgpt", "ChatGPT"], ["claude", "Claude"], ["grok", "Grok Bot"], ["muse", "Muse"],
] as const;

function screenshot(name: string, width: number, height: number, alt: string) {
  const src = `/assets/guide/${name}.webp`;
  return `<a class="guide-shot" href="${src}" target="_blank" rel="noopener noreferrer" aria-label="${escape(alt)}を別タブで拡大">
<img src="${src}" width="${width}" height="${height}" alt="${escape(alt)}" loading="lazy" decoding="async"></a>`;
}

export const grokCopyLabel = "Grok Bot 用にコピー（HTTP headers 形式）";
export const rawCopyLabel = "キー本体のみコピー（Muse / Codex など）";
export const issueKeyLabel = "AI 接続キーを発行する";

export function copy(key: string, label: string, value: string, rows = 2) {
  return `<div class="copy"><label for="${key}">${label}</label>
<div class="search"><textarea id="${key}" rows="${rows}" readonly>${escape(value)}</textarea>
<button class="button secondary" type="button" data-copy="${key}" aria-label="${label}をコピー" hidden>コピー</button></div>
<span role="status"></span></div>`;
}

function instructions(endpoint: string | undefined, signedIn: boolean) {
  const register = signedIn ? "ID を登録" : "Google でログインして ID を登録";
  const ownUrl = "①に表示される自分の URL";
  const pasteUrl = endpoint ? "「Server URL」に①の URL を貼り付け"
    : `${register}したら，${ownUrl} を「Server URL」に貼り付け`;
  return {
    chatgpt: `<h4>ChatGPT で追加メニューを開く</h4>
<p>「Plugins」右上の「Add」か「＋」を押し，<strong>Add custom MCP server</strong> を選びます．</p>
${screenshot("chatgpt-add", 1256, 389, "ChatGPT の Add メニューの一番下にある Add custom MCP server")}
<div class="guide-form"><div>
<h4>Karte Personal を登録する</h4>
<dl><dt>Name</dt><dd>Karte Personal</dd>
<dt>Server URL</dt><dd>${endpoint ? "①でコピーした URL" : `${register}したら，${ownUrl} を使います．`}</dd>
<dt>Authentication</dt><dd>画像と同じ設定を選びます．</dd></dl>
<p>接続先と注意事項を確認し，同意する場合は「I understand and want to continue」にチェックを入れ，<strong>Create as a plugin</strong> を押します．</p>
</div>${screenshot("chatgpt-new", 1166, 1505, "ChatGPT の名前と接続先の入力例と，画面下部の確認欄")}</div>
<h4>Google でログインする</h4>
<p>「ChatGPT からの接続を許可しますか？」と表示されたら，「許可して Google でログイン」を押し，Karte Personal に登録したアカウントを選びます．新しいチャットで Karte Personal を選択します．</p>`,

    claude: `<h4>Claude に Karte Personal を追加する</h4>
<p>「Plugins」→「Add」→「Add custom connector」を選びます．${pasteUrl}，「Continue」を押します．名前には <strong>Karte Personal</strong> と入力し，登録方法は「Automatic registration」を選びます．</p>
<p>「Add」で追加し，Karte Personal の右端にある <strong>Connect</strong> を押します．</p>
${screenshot("claude-before", 1669, 89, "Claude の接続前のコネクターと右端の Connect ボタン")}
<h4>Google でログインする</h4>
<p>「Claude からの接続を許可しますか？」と表示されたら，「許可して Google でログイン」を押し，Karte Personal に登録したアカウントを選びます．</p>
<h4>接続できたことを確認する</h4>
<p>Claude に戻り，Karte Personal の右側に <strong>Connected</strong> と表示されたら，「Show details」で検索（karte_search）と読み取り（karte_read）を確認します．</p>
${screenshot("claude-after", 1667, 143, "Claude でコネクターが Connected になった状態")}`,

    grok: `<h4>Grok Bot に接続先を追加する</h4>
<p>デスクトップ版の「Connect apps」から <strong>Add a custom connector</strong> を選びます．「Name」は Karte Personal，「Type」は Remote HTTPS にします．${pasteUrl}ます．</p>
${screenshot("grok", 1755, 1012, "Grok Bot の接続設定と，HTTP headers の左右の入力欄")}
<h4>接続キーを入力して保存する</h4>
<p>Karte Personal の「AI 接続キー」を開き，「使う AI」で「Grok Bot」を選んで「${issueKeyLabel}」を押します．発行直後の画面で「${grokCopyLabel}」を押します．</p>
<p>Grok Bot の「HTTP headers」の左に <strong>Authorization</strong> と入力し，右の「Value」にコピーした内容を貼り付けます．「Client ID」は空欄です．</p>
<p>コピーボタンが表示されないときは，「AI 接続キー（Bearer なし）」欄からキーをコピーし，先頭に「Bearer」と半角スペースを付けて「Value」に貼り付けます．</p>
<p>接続キーは URL やチャットに書かないでください．「Add plugin」で保存し，使う Bot で Karte Personal を選びます．</p>`,

    muse: `<h4>Muse のチャットで登録を依頼する</h4>
${endpoint ? `<p>下の依頼文には①の URL が入っています．このままコピーして Muse に送ります．<strong>チャットに接続キーは書かないでください．</strong></p>
${copy("muse-prompt", "Muse に送る依頼文", `Karte Personal というカスタムコネクターを作ってください．接続先は ${endpoint} です．リモート MCP で，自分のノートを検索し，読んだり書いたりします．接続キーをチャットに書かずに済むよう，認証情報の専用入力欄を表示してください．`, 6)}` :
    `<p>${register}すると，自分の URL が入った依頼文が表示されます．</p>`}
${screenshot("muse-new", 1577, 235, "Muse にコネクターの作成を依頼する送信前の入力例")}
<h4>専用の入力欄で接続する</h4>
<p>接続先を確認します．専用の入力欄が出ない場合は，そこで止めて管理者に相談してください．</p>
<p>Karte Personal の「AI 接続キー」を開き，「使う AI」で「Muse」を選んで「${issueKeyLabel}」を押します．発行直後の画面で「${rawCopyLabel}」を押し，Muse の専用の入力欄に貼り付けます．</p>
<p>「Settings」→「Connectors」→「Connected」に <strong>Karte Personal</strong> が表示されたら，接続テストに進みます．</p>
${screenshot("muse", 1512, 478, "Muse の Connected 一覧に表示されたコネクター")}`,
  };
}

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
      status.textContent = button.dataset.copyStatus ?? "コピーしました．";
    } catch {
      if (!grok) source.select();
      status.textContent = grok
        ? "コピーできませんでした．下のキーをコピーし，先頭に「Bearer」と半角スペースを付けて Grok Bot の「Value」に貼り付けてください．"
        : "選んだ文字をコピーしてください．";
    }
  });
}
`;

export function guide(context: PageContext) {
  const { url, viewer } = context;
  const selected = apps.find(([key]) => key === url.searchParams.get("ai"))?.[0] ?? "chatgpt";
  const home = viewer?.handle ? personalPath(viewer.handle) : undefined;
  const actions = (home ? `<a class="button secondary" href="${escape(home)}">Karte Personal を開く</a>
<a class="button secondary" href="${escape(home)}/connect">AI 接続キー</a>` : "") +
    (viewer?.shared ? '<a class="button secondary" href="/">Karte Team を開く</a>' : "");
  const endpoint = home ? url.origin + home + "/mcp" : undefined;
  const panels = instructions(endpoint, Boolean(viewer));
  const setupNotice = viewer ? "ID を登録すると，ここに自分の接続先 URL が表示されます．" :
    "Google でログインして ID を登録すると，ここに自分の接続先 URL が表示されます．";
  const setupAction = viewer ? '<a class="button primary" href="/onboarding">ID を登録する</a>' :
    '<a class="button primary" href="/auth/login">Google でログインしてはじめる</a>';

  return page("Karte Personal | AI 接続ガイド", `<main class="guide">
<section class="paper"><h1>Karte Personal</h1>
<p>Karte Personal では，メモや資料をまとめて管理し，普段使う AI から探したり記録したりできます．</p>
<p>ChatGPT と Claude は Google ログインだけで自分のノートにつながります．AI 接続キーは不要です．Grok Bot と Muse でつなぐときは接続キーを使います．</p>
${actions ? `<div class="actions">${actions}</div>` : ""}</section>
<section class="paper"><h2>AI とつなぐ</h2>
<nav class="actions" aria-label="使う AI を選ぶ">${apps.map(([key, name]) =>
    `<a class="button secondary" data-ai="${key}" href="/guide?ai=${key}"${key === selected ? ' aria-current="true"' : ""}>${name}</a>`).join("")}</nav>
<h3>${endpoint ? "① 接続先をコピー" : "① 接続先を確認する"}</h3>
${endpoint ? copy("mcp-url", "接続先 URL", endpoint) : `<p>${setupNotice}</p>
${setupAction}`}
<h3>② AI の設定画面でつなぐ</h3>
<p class="guide-hint">画像内の名前や URL は例です．${endpoint ? "①に表示される自分の URL を使ってください．" : ""}画像は別タブで拡大できます．</p>
<p class="guide-hint">すでにコネクターを登録している場合は，登録したときの名前で探してください．</p>
${apps.map(([key]) => `<div id="ai-${key}"${key === selected ? "" : " hidden"}>${panels[key]}</div>`).join("")}
<h3>③ 接続テストをする</h3>
${copy("test-prompt", "試すときの質問", "Karte Personal で最近の記録を探して，タイトルを 3 件まで教えてください．")}
<p>この質問を AI のチャットに貼り付けて送ります．Karte Personal の記録をもとに答えが返れば，接続できています．</p>
</section></main>`, context, { section: "guide", script: guidePath });
}

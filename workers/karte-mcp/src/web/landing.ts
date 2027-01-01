import { personalPath } from "../personal";
import { escape, page, type PageContext } from "./layout";

const download = "https://github.com/kirimine170/Karte/releases/tag/latest-main-successful-build";
export const landingStyle = "/assets/landing.css";

const icons = {
  note: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/>',
  table: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18M3 15h18M9 10v10"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21v-2a6 6 0 0 1 6-6h4a6 6 0 0 1 6 6v2"/>',
  team: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20v-2a5 5 0 0 1 5-5h3a5 5 0 0 1 5 5v2M16 4.7a3.5 3.5 0 0 1 0 6.6M18 13.3a5 5 0 0 1 3.5 4.7v2"/>',
  desktop: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>',
  browser: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
};
function icon(name: keyof typeof icons) {
  return `<svg class="lp-icon" viewBox="0 0 24 24" width="28" height="28" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`;
}

export function landing(context: PageContext) {
  const viewer = context.viewer;
  let target = "/auth/login";
  let label = "Google でログインしてはじめる";
  let browserLabel = "ログインする";
  let endTitle = "Karte Personal をはじめる";
  let endText = "Google でログインしたら，自分の個人 ID を登録してください．";
  if (viewer?.shared) {
    target = "/";
    label = "Karte Team を開く";
    browserLabel = label;
    endTitle = "チームで資料を共有する";
    endText = "Karte Team では，チームで資料を共有して一緒に読み書きできます．今は β テスト中です．";
  } else if (viewer?.handle) {
    target = personalPath(viewer.handle);
    label = "自分の Karte を開く";
    browserLabel = label;
    endTitle = "自分のノートに戻る";
    endText = "自分のノートを開いて，読み書きを続けられます．";
  } else if (viewer) {
    target = "/onboarding";
    label = "個人 ID を登録する";
    browserLabel = label;
    endText = "個人 ID を登録すると，Karte Personal でノートを作成できます．";
  }
  const href = escape(target);
  return page("Karte | Markdown のノートを書いて，AI から読み書きする", `<div class="landing">
<main>
<section class="lp-hero" aria-labelledby="lp-title">
<div class="lp-inner lp-hero-grid">
<div class="lp-hero-copy">
<p class="lp-eyebrow"><span>01</span> KARTE</p>
<h1 id="lp-title">Markdown でノートを書き，<br><span>AI からも読み書きする．</span></h1>
<p class="lp-lead">Karte は，メモや資料を Markdown で書くノートアプリです．デスクトップ版とブラウザ版があり，接続した AI にもノートの検索や作成を頼めます．</p>
<div class="lp-actions">
<a class="button primary" href="${href}">${label} <span aria-hidden="true">→</span></a>
<a class="button secondary" href="${download}">デスクトップ版をダウンロード <span aria-hidden="true">↗</span></a>
</div>
<p class="lp-note">対応 OS：Windows，macOS，Linux</p>
</div>
<figure class="lp-visual">
<div class="lp-window">
<div class="lp-window-head"><span class="lp-dots" aria-hidden="true"><i></i><i></i><i></i></span><span>打ち合わせ.md</span></div>
<div class="lp-source" aria-hidden="true"><p class="lp-syntax"># 打ち合わせの記録</p><p>次のイベントについて相談しました．</p><p class="lp-syntax">## 決まったこと</p><p>- 会場の候補を 2 つに絞る</p><p>- 来週までに告知文を書く</p></div>
<div class="lp-preview">
<p class="lp-preview-title">打ち合わせの記録</p>
<p>次のイベントについて相談しました．</p>
<p class="lp-preview-sub">決まったこと</p>
<ul><li>会場の候補を 2 つに絞る</li><li>来週までに告知文を書く</li></ul>
</div>
</div>
<figcaption>Markdown のノートの表示例</figcaption>
</figure>
</div>
</section>

<section class="lp-inner lp-section" id="features" aria-labelledby="lp-features">
<p class="lp-section-label"><span>02</span> FEATURES</p>
<h2 id="lp-features">Karte でできること</h2>
<div class="lp-features">
<article class="lp-card">${icon("note")}<h3>Markdown ノート</h3><p>メモや議事録を Markdown で残せます．デスクトップ版では，編集した内容がすぐ隣のプレビューに反映されます．保存したノートは PDF に書き出せます．</p></article>
<article class="lp-card">${icon("table")}<h3>CSV と画像</h3><p>デスクトップ版のノートには，CSV の表や画像を貼り付けたり，ファイルをドロップして追加したりできます．CSV ファイルは <code>@import</code> を書いて読み込むこともできます．</p></article>
<article class="lp-card">${icon("user")}<h3>Karte Personal</h3><p>Google アカウントでログインして個人 ID を登録すると，自分専用のページでノートを作成，検索，編集できます．</p></article>
<article class="lp-card">${icon("team")}<h3 class="lp-team-title">Karte Team <span class="lp-badge">β テスト中</span></h3><p>チームで資料を共有して，一緒に読み書きできます．</p></article>
</div>
</section>

<section class="lp-ai-band" id="ai" aria-labelledby="lp-ai">
<div class="lp-inner lp-section lp-ai">
<div>
<p class="lp-section-label"><span>03</span> AI CONNECTION</p>
<h2 id="lp-ai">AI から自分のノートを使う</h2>
<p>Karte Personal には，自分専用の MCP 接続先があります．ChatGPT，Claude，Grok Bot，Muse などを接続すると，AI がノートを検索して読み，新しいノートの作成や既存ノートの編集もできます．</p>
<p>ChatGPT と Claude は Google ログインで接続します．Grok Bot と Muse では，Karte で発行した AI 接続キーを使います．発行したキーは不要になったら取り消せます．</p>
<a class="button secondary" href="/guide">AI の接続ガイドを見る <span aria-hidden="true">→</span></a>
</div>
<div class="lp-ai-side">
<div class="lp-endpoint">
<p class="lp-endpoint-label">個人用 MCP の接続先</p>
<code>https://karte.hacksick.com/@&lt;個人 ID&gt;/mcp</code>
<ul class="lp-clients"><li>ChatGPT</li><li>Claude</li><li>Grok Bot</li><li>Muse</li></ul>
</div>
<div class="lp-ephy"><h3>ephy との連携</h3><p>ephy（HackSick が開発している AI エージェント，まだ一般公開前）と Karte Personal を連携すると，ノートの画面から「ephy にお願いする」を選べます．開いているノートのタイトルと URL を付けて ephy が開きます．</p></div>
</div>
</div>
</section>

<section class="lp-inner lp-section" id="apps" aria-labelledby="lp-apps">
<p class="lp-section-label"><span>04</span> DESKTOP &amp; BROWSER</p>
<h2 id="lp-apps">デスクトップ版とブラウザ版</h2>
<div class="lp-apps">
<article class="lp-app">${icon("desktop")}<h3>デスクトップ版</h3><p>Windows，macOS，Linux 用のアプリです．手元のフォルダーに Markdown ファイルを保存して管理します．</p><a href="${download}">GitHub からダウンロード <span aria-hidden="true">↗</span></a></article>
<article class="lp-app">${icon("browser")}<h3>ブラウザ版</h3><p>Google アカウントでログインすると，アプリを入れなくても Karte Personal のノートを書いたり，検索したりできます．</p><a href="${href}">${browserLabel} <span aria-hidden="true">→</span></a></article>
</div>
<div class="lp-sync"><h3>デスクトップ版と Karte Personal の同期</h3><p>デスクトップ版で Karte Personal に接続し，「今すぐ同期」を押すと，個人のノートを取り込めます．取り込んだノートはデスクトップ版で編集でき，もう一度同期するとブラウザ版にも反映されます．</p></div>
</section>

<section class="lp-inner lp-start" aria-labelledby="lp-start">
<div><h2 id="lp-start">${endTitle}</h2><p>${endText}</p></div>
<a class="button primary" href="${href}">${label} <span aria-hidden="true">→</span></a>
</section>
</main>
<footer class="lp-footer">
<div class="lp-inner">
<div class="lp-footer-top">
<div><p class="lp-footer-brand">Karte</p><p>運営：<a href="https://hacksick.com/">HackSick</a></p></div>
<nav aria-label="フッターのメニュー"><a href="/guide">AI 接続ガイド</a><a href="https://hacksick.com/karte/privacy/">プライバシーポリシー</a><a href="https://hacksick.com/karte/terms/">利用規約</a></nav>
</div>
<p class="lp-contact">問い合わせ：<a href="mailto:info@hacksick.com">info@hacksick.com</a></p>
</div>
</footer>
</div>`, context, { landing: true });
}

export const landingCss = `
body:has(> .landing) > .topbar nav { width: min(100%, 76rem); margin-inline: auto; }
.landing { flex: 1; display: flex; flex-direction: column; overflow-wrap: break-word; font-family: Inter, Arial, "Noto Sans JP", "Hiragino Sans", "Yu Gothic", "メイリオ", sans-serif; }
.landing main { flex: 1; }
.landing *, .landing *::before, .landing *::after { box-sizing: border-box; }
.lp-inner { width: min(100% - 4rem, 72rem); margin-inline: auto; }
.landing h1, .landing h2, .landing h3 { font-family: "Helvetica Neue", Helvetica, Arial, "Noto Sans JP", "Hiragino Sans", sans-serif; line-height: 1.35; letter-spacing: -.025em; text-wrap: balance; }
.landing p { line-height: 1.9; }
.landing .button { display: inline-flex; align-items: center; justify-content: space-between; gap: 1.5rem; padding: .85rem 1.1rem; border-radius: 0; max-width: 100%; font-size: .95rem; line-height: 1.5; }
.lp-hero {
  border-bottom: 1px solid var(--line);
  background-image: linear-gradient(to right, color-mix(in srgb, var(--line) 38%, transparent) 1px, transparent 1px),
    linear-gradient(to bottom, color-mix(in srgb, var(--line) 38%, transparent) 1px, transparent 1px);
  background-size: 64px 64px;
}
.lp-hero-grid { display: grid; grid-template-columns: minmax(0, 1.35fr) minmax(0, .85fr); align-items: center; gap: 3rem; padding-block: 5.5rem; }
.lp-eyebrow, .lp-section-label { font: 700 .75rem/1.5 var(--font-mono); letter-spacing: .13em; }
.landing .lp-eyebrow { margin: 0 0 1.75rem; width: fit-content; background: var(--bg); padding-right: .5rem; }
.lp-eyebrow span, .lp-section-label span { color: var(--accent); margin-right: .8rem; }
.landing h1 { font-size: clamp(1.9rem, 3vw, 2.75rem); font-weight: 650; letter-spacing: -.05em; line-height: 1.3; margin: 0; }
.landing h1 span { color: var(--accent); }
.landing .lp-lead { font-size: 1.05rem; max-width: 34rem; margin: 1.75rem 0 0; background: color-mix(in srgb, var(--bg) 85%, transparent); }
.lp-actions { display: flex; flex-wrap: wrap; gap: .75rem; margin-top: 2rem; }
.landing .lp-note { color: var(--muted); font-size: .82rem; margin: 1rem 0 0; }

.lp-visual { position: relative; margin: 0; min-width: 0; padding: 1.5rem 1.25rem 0 0; }
.lp-visual::before { content: ""; position: absolute; inset: 0 0 2.75rem 1.25rem; border: 1px solid var(--accent); background: var(--accent); }
.lp-window { position: relative; background: var(--panel); border: 1px solid var(--line-strong); }
.lp-window-head { display: flex; align-items: center; gap: 1rem; padding: .8rem 1.1rem; border-bottom: 1px solid var(--line); font: .78rem/1.5 var(--font-mono); color: var(--muted); }
.lp-dots { display: inline-flex; gap: .3rem; }
.lp-dots i { width: .5rem; height: .5rem; border: 1px solid var(--muted); border-radius: 50%; }
.lp-source { padding: 1rem 1.25rem; border-bottom: 1px solid var(--line); background: var(--bg); }
.landing .lp-source p { margin: 0; font: .8rem/1.8 var(--font-mono); }
.landing .lp-source .lp-syntax { color: var(--accent); }
.lp-preview { padding: 1rem 1.25rem 1.25rem; font-size: .9rem; }
.landing .lp-preview p { margin: .4rem 0; }
.landing .lp-preview-title { font-size: 1.35rem; font-weight: 650; }
.landing .lp-preview-sub { font-size: 1rem; font-weight: 650; margin-top: 1rem; }
.lp-preview ul { margin: .4rem 0 0; padding-left: 1.25rem; }
.lp-visual figcaption { padding: .65rem 0 0; text-align: right; color: var(--ink); font-size: .78rem; }

.lp-section { padding-block: 5rem; }
.landing .lp-section-label { border-top: 1px solid var(--ink); padding-top: 1rem; margin: 0 0 1.75rem; }
.landing h2 { font-size: clamp(1.75rem, 3vw, 2.5rem); font-weight: 650; letter-spacing: -.04em; margin: 0 0 2rem; }
.landing h3 { font-size: 1.15rem; font-weight: 650; margin: 0 0 .75rem; }
.landing article p, .landing .lp-sync p, .landing .lp-ephy p { margin: 0; color: var(--muted); }
.landing .lp-team-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: .4rem .5rem; }
.lp-badge { display: inline-block; border: 1px solid var(--accent); color: var(--accent); border-radius: 3px; padding: .1rem .4rem; font-size: .7rem; font-weight: 500; line-height: 1.5; letter-spacing: 0; white-space: nowrap; }
.lp-icon { display: block; color: var(--accent); margin-bottom: 1.5rem; }
.lp-features { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border-top: 1px solid var(--line); border-left: 1px solid var(--line); }
.landing .lp-card { margin: 0; padding: 1.6rem 1.25rem; border: 0; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); background: var(--panel); }

.lp-ai-band { background: var(--panel); border-block: 1px solid var(--line); }
.lp-ai { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 0 4rem; }
.lp-ai > .lp-section-label { grid-column: 1 / -1; }
.lp-ai > div { min-width: 0; }
.landing .lp-ai > div:first-of-type > p { margin-bottom: 1.25rem; }
.lp-ai .button { margin-top: .75rem; }
.lp-ai-side { display: flex; flex-direction: column; gap: 1rem; }
.lp-endpoint { border: 1px solid var(--ink); background: var(--ink); color: var(--bg); padding: 1.75rem; }
.landing .lp-endpoint-label { margin: 0 0 1rem; font-size: .85rem; }
.landing .lp-endpoint code { display: block; background: none; padding: 0; font-size: .95rem; overflow-wrap: anywhere; line-height: 1.8; }
.lp-clients { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: .6rem; margin: 1.75rem 0 0; padding: 0; list-style: none; }
.lp-clients li { border: 1px solid color-mix(in srgb, var(--bg) 45%, var(--ink)); padding: .65rem .85rem; }
.lp-ephy { border: 1px solid var(--line); border-left: 3px solid var(--accent); padding: 1.25rem 1.5rem; background: var(--bg); }
.lp-ai-side { padding-top: .25rem; }

.lp-apps { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 1.25rem; }
.landing .lp-app { display: flex; flex-direction: column; align-items: flex-start; margin: 0; padding: 2rem; border: 1px solid var(--line); background: var(--panel); }
.lp-app > a { margin-top: auto; padding-top: 1.5rem; }
.lp-sync { margin-top: 1.25rem; padding: 1.5rem 2rem; border: 1px solid var(--line); border-top: 3px solid var(--accent); }
.lp-start { display: flex; align-items: center; justify-content: space-between; gap: 2rem; padding-block: 3rem 5rem; border-top: 1px solid var(--line); }
.landing .lp-start h2 { font-size: clamp(1.5rem, 2.6vw, 2rem); margin-bottom: .5rem; }
.landing .lp-start p { margin: 0; color: var(--muted); }
.lp-start .button { flex: none; }
.lp-footer { background: var(--panel); border-top: 3px solid var(--line-strong); padding-block: 2rem; }
.lp-footer-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 1.5rem; }
.landing .lp-footer p { margin: 0; }
.landing .lp-footer-brand { font-size: 1.4rem; font-weight: 750; margin-bottom: .25rem; }
.lp-footer nav { display: flex; flex-wrap: wrap; gap: .75rem 1.5rem; padding-top: .4rem; }
.landing .lp-contact { margin-top: 1.5rem; padding-top: 1.25rem; border-top: 1px solid var(--line); color: var(--muted); }

@media (max-width: 980px) {
  .lp-hero-grid { grid-template-columns: minmax(0, 1fr); gap: 3rem; padding-block: 3.5rem; }
  .lp-visual { width: min(100%, 34rem); }
  .lp-features { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .lp-ai { grid-template-columns: minmax(0, 1fr); gap: 2rem; }
  .lp-start { flex-direction: column; align-items: flex-start; }
}
@media (max-width: 600px) {
  .lp-inner { width: calc(100% - 2rem); }
  .lp-hero-grid { padding-block: 2.5rem 2.75rem; gap: 2.25rem; }
  .landing .lp-eyebrow { margin-bottom: 1.25rem; }
  .landing h1 { font-size: clamp(1.2rem, calc((100vw - 2rem) / 13.8), 2.4rem); letter-spacing: -.045em; line-height: 1.4; }
    .landing h1 span { display: block; }
  .landing .lp-lead { font-size: .95rem; margin-top: 1.25rem; }
  .lp-actions { flex-direction: column; margin-top: 1.5rem; }
  .landing .lp-actions .button, .landing .lp-start .button { width: 100%; }
  .lp-visual { padding-top: 1rem; padding-right: .75rem; }
  .lp-visual::before { left: .75rem; }
  .lp-section { padding-block: 3rem; }
  .lp-features, .lp-apps { grid-template-columns: minmax(0, 1fr); }
  .lp-apps { gap: 1rem; }
  .lp-icon { margin-bottom: 1rem; }
  .landing .lp-app { padding: 1.5rem 1.25rem; }
  .lp-sync { padding: 1.25rem; }
  .lp-endpoint { padding: 1.25rem; }
  .lp-start { padding-block: 2.5rem 3rem; gap: 1.5rem; }
  .lp-footer-top, .lp-footer nav { flex-direction: column; }
}
@media screen {
  :root[data-theme="hc"] .lp-hero { background-image: none; }
  :root[data-theme="hc"] .lp-visual::before { background: var(--bg); border: 2px solid var(--line); }
}
:root[data-theme="dark"] .lp-endpoint {
 background: var(--bg); color: var(--ink); border-color: var(--accent);
}
@media screen and (prefers-color-scheme: dark) {
 :root:not([data-theme]) .lp-endpoint {
   background: var(--bg); color: var(--ink); border-color: var(--accent);
 }
}
@media print {
 .landing .lp-actions, .landing .lp-start { display: none; }
}
`;

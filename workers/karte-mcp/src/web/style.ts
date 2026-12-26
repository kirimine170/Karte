export const css = `
:root {
  color-scheme: light;
  font: 14px/1.7 "メイリオ", "Hiragino Kaku Gothic ProN", system-ui, sans-serif;
  --font-mono: "SF Mono", Menlo, Consolas, monospace;
  --bg: #f7f7f5;
  --panel: #ffffff;
  --ink: #18181b;
  --muted: #5b5b63;
  --line: #d2d2d4;
  --line-strong: #18181b;
  --accent: #6725bd;
  --accent-glow: #6725bd33;
  --button-bg: #ffffff;
  --button-ink: #18181b;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: #101014;
  --panel: #19191d;
  --ink: #f4f4f5;
  --muted: #adadb5;
  --line: #424247;
  --line-strong: #a0a0a8;
  --accent: #c3a2ff;
  --accent-glow: #c3a2ff40;
  --button-bg: #19191d;
  --button-ink: #f4f4f5;
}
:root[data-theme="hc"] {
  color-scheme: light;
  --bg: #ffffff;
  --panel: #ffffff;
  --ink: #000000;
  --muted: #000000;
  --line: #000000;
  --line-strong: #000000;
  --accent: #000000;
  --accent-glow: #00000040;
  --button-bg: #ffffff;
  --button-ink: #000000;
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: flex; flex-direction: column; color: var(--ink); background: var(--bg); }
a { color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; box-shadow: 0 0 0 4px var(--accent-glow); }
.topbar { background: var(--panel); border-bottom: 3px solid var(--line-strong); }
.topbar nav, .controls, .controls form, .search {
  display: flex; align-items: center; gap: .5rem;
}
.topbar nav { justify-content: space-between; flex-wrap: wrap; padding: .75rem 1.25rem; gap: .75rem 1rem; }
.controls { flex-wrap: wrap; gap: .5rem 1rem; }
.brand { font-size: 1.5rem; font-weight: 750; text-decoration: none; }
input, select, textarea, button {
  font: inherit; color: inherit; background: var(--panel);
  border: 1px solid var(--line); border-radius: 6px; padding: .4rem .65rem;
}
button {
  border-color: var(--line-strong); background: var(--button-bg); color: var(--button-ink);
  cursor: pointer; white-space: nowrap;
}
button.secondary { border-color: var(--line); }
button:hover { background: var(--bg); }
.sync-notice { margin: 0; padding: .65rem 1.25rem; background: var(--accent-glow); border-bottom: 1px solid var(--line-strong); }
.workspace {
  display: grid; grid-template-columns: minmax(16rem, 22rem) minmax(0, 1fr);
  flex: 1;
}
.sidebar {
  padding: 1.25rem; background: var(--panel); border-right: 1px solid var(--line);
  display: flex; flex-direction: column; min-height: 0;
}
.sidebar label { display: block; margin-bottom: .35rem; }
.search input { flex: 1; width: 100%; min-width: 0; }
.sidebar h2 { margin: 1.25rem 0 .5rem; font-size: .95rem; color: var(--ink); }
.list { min-height: 0; overflow: auto; overflow-wrap: anywhere; }
.documents { list-style: none; margin: 0; padding: 3px; }
.documents li + li { margin-top: .25rem; }
.documents a {
  display: block; padding: .55rem .75rem; border-radius: 6px;
  border: 1px solid transparent; border-left-width: 3px;
  color: var(--ink); text-decoration: none;
}
.documents a:hover { background: var(--bg); }
.documents a[aria-current="page"] { background: var(--bg); border-left-color: var(--accent); }
.doc-title, .doc-path { display: block; }
.doc-title { font-weight: 700; }
.doc-path { color: var(--muted); font: .85rem var(--font-mono); }
.preview { padding: clamp(1rem, 3vw, 2.5rem); min-width: 0; overflow-wrap: anywhere; }
.paper, .message {
  background: var(--panel); border: 1px solid var(--line);
  border-radius: 4px; padding: clamp(1rem, 3vw, 2.25rem);
}
.guide { width: min(100% - 2rem, 48rem); margin: 2rem auto; display: grid; grid-template-columns: minmax(0, 1fr); gap: 1rem; overflow-wrap: anywhere; }
.admin { width: min(100% - 2rem, 72rem); margin: 1rem auto 2rem; }
.admin section + section { margin-top: 1.5rem; }
.admin .paper h2 { margin-top: 0; }
.admin .summary {
  display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr)); gap: .75rem;
}
.admin .summary > div { background: var(--panel); border: 1px solid var(--line); border-radius: 4px; padding: .75rem 1rem; }
.admin .summary dd { margin: .25rem 0 0; font-weight: 700; }
.admin .search { max-width: 34rem; }
.admin .table-scroll { overflow-x: auto; }
.admin table { width: 100%; border-collapse: collapse; text-align: left; }
.admin th, .admin td { border-bottom: 1px solid var(--line); padding: .55rem .75rem; white-space: nowrap; }
.keys { list-style: none; padding: 0; }
.keys li { padding: .75rem 0; border-top: 1px solid var(--line); }
.keys form { margin-top: .5rem; }
.guide h2 { margin-top: 0; }
.guide h3 { margin: 1.75rem 0 .75rem; padding-top: 1.25rem; border-top: 1px solid var(--line); }
.guide h4 { margin: 1.5rem 0 .4rem; font-size: 1.1rem; }
.guide h4 + p, .guide-hint { margin-top: 0; }
.guide-hint, .guide [role="status"] { color: var(--muted); font-size: .95rem; }
.guide textarea { flex: 1; min-width: 0; field-sizing: content; resize: vertical; }
.guide .search { align-items: start; }
.key-copy button { white-space: normal; text-align: start; }
.key-copy button[hidden] { display: none; }
.key-copy label { display: block; margin-top: .75rem; }
.key-copy textarea { display: block; width: 100%; }
.key-copy .guide-hint { margin: .5rem 0 0; }
.guide-shot { display: block; margin: .8rem auto 0; border-radius: 7px; cursor: zoom-in; }
.guide-shot img { display: block; width: 100%; height: auto; border: 1px solid var(--line); border-radius: inherit; }
.guide-shot:hover { outline: 2px solid var(--accent); }
.guide-shot + .guide-shot { margin-top: .3rem; }
.guide-form { margin-top: 1.5rem; }
.guide-form h4 { margin-top: 0; }
.guide-form dt { font-weight: bold; }
.guide-form dd { margin: 0 0 .75rem; }
@media (max-width: 440px) {
  .guide nav.actions { display: grid; grid-template-columns: 1fr 1fr; text-align: center; }
  .guide .search { flex-direction: column; }
  .guide textarea { flex: none; width: 100%; }
  .guide .search button { align-self: end; }
}
@media (min-width: 650px) {
  .guide-form { display: grid; grid-template-columns: 2fr 3fr; gap: 1.5rem; align-items: start; }
  .guide-form .guide-shot { margin: 0; min-width: 0; }
}
.actions { display: flex; align-items: center; flex-wrap: wrap; gap: .6rem 1rem; }
.button { display: inline-block; padding: .35rem .7rem; border: 1px solid var(--accent); border-radius: 6px; text-decoration: none; }
.button:hover, .button[aria-current="true"] { background: var(--accent-glow); }
.button[aria-current="true"] { font-weight: bold; }
.button.primary { background: var(--accent); color: var(--panel); font-weight: bold; }
.button.primary:hover { text-decoration: underline; }
.editor { display: grid; gap: .5rem; }
.editor textarea { width: 100%; resize: vertical; }
.message { max-width: 42rem; margin: 2rem auto; }
h1, article :is(h2, h3, h4, h5, h6) { color: var(--ink); line-height: 1.35; }
h1 { margin: 0 0 .75rem; font-size: clamp(1.45rem, 3vw, 2rem); }
.meta {
  display: flex; flex-wrap: wrap; gap: .25rem 1.25rem;
  color: var(--muted); font-size: .9rem; margin: .75rem 0 0;
}
.meta div { display: flex; flex-wrap: wrap; gap: .35rem; }
.meta dd { margin: 0; }
.meta time { font-family: var(--font-mono); }
article { margin-top: 1.4rem; padding-top: .75rem; border-top: 1px solid var(--line); overflow-x: auto; }
pre { overflow: auto; background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: .8rem; }
:not(pre) > code { background: var(--bg); padding: .1em .25em; }
blockquote { margin-inline: 0; padding-inline: 1rem; border-left: 3px solid var(--line-strong); }
table { border-collapse: collapse; }
.align-left { text-align: left; }
.align-center { text-align: center; }
.align-right { text-align: right; }
td, th { padding: .35rem .65rem; border: 1px solid var(--line); }
th { background: var(--bg); }
.csv :is(th, td) { white-space: pre-wrap; overflow-wrap: anywhere; min-width: 4rem; }
@media screen and (min-width: 701px) {
  body:has(.workspace) { height: 100dvh; }
  .workspace { min-height: 0; }
  .preview { overflow: auto; }
}
@media screen and (max-width: 700px) {
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .sidebar { border-right: 0; border-bottom: 1px solid var(--line); padding: .85rem 1rem; }
  .list { max-height: 12rem; }
  .message { margin: 1rem; }
}
@media print {
  :root[data-theme] {
    color-scheme: light;
    --bg: #fff;
    --panel: #fff;
    --ink: #000;
    --muted: #000;
    --line: #777;
    --line-strong: #000;
    --accent: #000;
  }
  .topbar, .sidebar, .sync-notice, .actions, button, input, select { display: none; }
  body, .workspace { display: block; min-height: 0; }
  .preview, .paper { padding: 0; border: 0; }
  article, pre { overflow: visible; }
  .paper { overflow-wrap: anywhere; }
  a { text-decoration: underline; }
  a:focus-visible { outline: none; box-shadow: none; }
  .paper :is(h1, h2, h3, h4, h5, h6) { break-after: avoid-page; }
  .meta { display: block; break-inside: avoid-page; }
  .meta div { display: block; }
  .meta dt, .meta dd { display: inline; }
  .meta dt { margin-inline-end: .35rem; }
  pre { white-space: pre-wrap; }
  img { max-width: 100%; max-height: 85vh; object-fit: contain; }
  table { width: 100%; table-layout: fixed; }
  tr { break-inside: avoid-page; }
}
`;

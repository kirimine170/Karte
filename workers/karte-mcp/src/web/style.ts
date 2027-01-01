const dark = `
  color-scheme: dark;
  --bg: #101014;
  --panel: #19191d;
  --ink: #f4f4f5;
  --muted: #adadb5;
  --line: #424247;
  --line-strong: #a0a0a8;
  --accent: #c3a2ff;
  --accent-glow: #c3a2ff40;
  --danger: #ffb1bb;
  --danger-bg: #391b25;
`;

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
  --danger: #a22239;
  --danger-bg: #fff0f2;
}
:root[data-theme="dark"] {${dark}}
@media screen and (prefers-color-scheme: dark) {
  :root:not([data-theme]) {${dark}}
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
  --danger: #8f0021;
  --danger-bg: #ffffff;
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: flex; flex-direction: column; color: var(--ink); background: var(--bg); }
a { color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; box-shadow: 0 0 0 4px var(--accent-glow); }
.topbar { background: var(--panel); border-bottom: 3px solid var(--line-strong); }
.topbar nav, .nav-links, .controls, .controls form, .search {
  display: flex; align-items: center; gap: .5rem;
}
.topbar nav, .topbar > .brand { padding: .75rem 1.25rem; }
.topbar nav { flex-wrap: wrap; gap: .75rem 1rem; }
.nav-links, .controls { flex-wrap: wrap; }
.nav-links a {
  color: var(--ink); padding: .35rem .6rem; border-radius: 6px;
  border: 1px solid transparent; text-decoration: none;
}
.nav-links a:hover { text-decoration: underline; }
.nav-links a[aria-current="page"] {
  color: var(--accent); background: var(--accent-glow); border-color: var(--accent); font-weight: 700;
}
.controls { margin-inline-start: auto; gap: .5rem .75rem; }
.theme-status { color: var(--danger); }
.theme-status:empty { position: absolute; }
.brand { display: inline-flex; align-items: center; gap: .5rem; font-size: 1.5rem; font-weight: 750; text-decoration: none; }
.brand-mark { display: block; width: 24px; height: 24px; flex: none; border-radius: 6px; }
:root[data-theme="hc"] .brand-mark { outline: 2px solid var(--line-strong); outline-offset: 1px; }
input, select, textarea {
  font: inherit; color: inherit; background: var(--panel);
  border: 1px solid var(--line); border-radius: 6px; padding: .4rem .65rem;
}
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
.list-heading { display: none; }
.search input { flex: 1; width: 100%; min-width: 0; }
.search-summary { display: flex; align-items: baseline; flex-wrap: wrap; gap: .25rem .75rem; }
.sidebar .search-summary { margin: 1.25rem 0 .5rem; font-size: .95rem; }
.sidebar h2 { margin: 0; font-size: inherit; }
.search-limit { margin: 0 0 .5rem; color: var(--muted); font-size: .9rem; }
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
.doc-meta { display: flex; align-items: baseline; flex-wrap: wrap; gap: .15rem .65rem; color: var(--muted); font-size: .85rem; }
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
.keys .button { margin-top: .5rem; }
.issue-options { margin: 1.25rem 0; }
.issue-options summary { cursor: pointer; color: var(--accent); }
.guide h2 { margin-top: 0; }
.guide h3 { margin: 1.75rem 0 .75rem; padding-top: 1.25rem; border-top: 1px solid var(--line); }
.guide h4 { margin: 1.5rem 0 .4rem; font-size: 1.1rem; }
.guide h4 + p, .guide-hint { margin-top: 0; }
.guide-hint, .guide .copy [role="status"] { color: var(--muted); font-size: .95rem; }
.guide textarea { flex: 1; min-width: 0; field-sizing: content; resize: vertical; }
.guide .search { align-items: start; }
.key-copy button { white-space: normal; text-align: start; }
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
.list-back { display: none; }
.button {
  display: inline-block; padding: .4rem .8rem; border: 1px solid var(--line-strong); border-radius: 6px;
  font: inherit; background: var(--panel); color: var(--ink); text-decoration: none; cursor: pointer;
}
.button[hidden] { display: none; }
.button:hover { text-decoration: underline; }
.button.primary { border-color: var(--accent); background: var(--accent); color: var(--panel); font-weight: 700; }
.button.secondary:hover { background: var(--bg); }
.button.danger { border-color: var(--danger); color: var(--danger); background: var(--danger-bg); font-weight: 700; }
.button[aria-current="true"] { border-color: var(--accent); background: var(--accent-glow); font-weight: 700; }
p[role="alert"], .save-notice { padding: .6rem .85rem; border: 1px solid; border-radius: 6px; }
p[role="alert"] { margin: .5rem 0; color: var(--danger); background: var(--danger-bg); }
[aria-invalid="true"] { border-color: var(--danger); }
.save-notice { margin: 0 0 1rem; color: var(--ink); background: var(--accent-glow); border-color: var(--accent); }
.editor { display: grid; gap: .5rem; }
.editor textarea { width: 100%; resize: vertical; }
.editor-hint { margin: 0; color: var(--muted); font-size: .9rem; }
.message { width: min(100% - 2rem, 42rem); margin: 2rem auto; overflow-wrap: anywhere; }
.message h1 { text-wrap: balance; }
h1, article :is(h2, h3, h4, h5, h6) { color: var(--ink); line-height: 1.35; }
h1 { margin: 0 0 .75rem; font-size: clamp(1.45rem, 3vw, 2rem); }
.meta {
  display: flex; flex-wrap: wrap; gap: .25rem 1.25rem;
  color: var(--muted); font-size: .9rem; margin: .75rem 0 0;
}
.meta div { display: flex; flex-wrap: wrap; gap: .35rem; }
.meta dd { margin: 0; }
.meta time { font-family: var(--font-mono); }
.ephy-details { display: grid; gap: .4rem; margin: 1rem 0; }
.ephy-ask { margin: .6rem 0 0; font-size: .9rem; }
article { margin-top: 1.4rem; padding-top: .75rem; border-top: 1px solid var(--line); overflow-x: auto; }
.karte-math-display { display: block; overflow-x: auto; text-align: center; margin: 1rem 0; padding: .5rem 0; }
.karte-math-display math { font-size: 1.2em; }
.katex-error { color: var(--danger); }
.karte-mermaid {
  margin: 1rem 0; padding: 1rem; overflow: auto;
  background: var(--bg); border: 1px solid var(--line); border-radius: 6px;
  --mermaid-background: var(--bg);
  --mermaid-edgeLabelBackground: var(--bg);
}
.karte-mermaid > svg { display: block; height: auto; max-inline-size: 100%; margin-inline: auto; }
.karte-mermaid-source, .karte-mermaid-error { margin: 0; }
.karte-mermaid-error { margin-bottom: .5rem; color: var(--danger); }
:root[data-theme="hc"] .karte-mermaid {
  --mermaid-mainBkg: var(--panel);
  --mermaid-primaryColor: var(--panel);
  --mermaid-primaryTextColor: var(--ink);
  --mermaid-nodeTextColor: var(--ink);
  --mermaid-primaryBorderColor: var(--line);
  --mermaid-lineColor: var(--ink);
  --mermaid-dropShadow: none;
}
@media (prefers-reduced-motion: reduce) {
  .karte-mermaid :is(.edge-step-dot, .edge-step-highlight) { display: none; }
}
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
.karte-chart-figure { margin: 1.2em 0; }
.karte-chart svg { display: block; max-width: 100%; height: auto; margin-inline: auto; fill: var(--ink); }
.karte-chart .chart-grid { stroke: var(--line); }
.karte-chart .chart-axis { stroke: var(--ink); stroke-width: 1.5; }
.karte-chart .chart-curve { fill: none; stroke: var(--ink); stroke-width: 2; }
.karte-chart .chart-marker { fill: var(--panel); stroke: var(--ink); stroke-width: 1.5; }
.karte-chart .chart-bar { stroke: var(--ink); }
.karte-chart .chart-bar[data-series="0"] { fill: var(--ink); }
.karte-chart .chart-bar[data-series="1"] { fill: color-mix(in srgb, var(--ink) 68%, var(--panel)); }
.karte-chart .chart-bar[data-series="2"] { fill: color-mix(in srgb, var(--ink) 38%, var(--panel)); }
.karte-chart .chart-bar[data-series="3"] { fill: color-mix(in srgb, var(--ink) 16%, var(--panel)); }
.karte-chart .chart-hatch { fill: none; stroke: var(--ink); stroke-width: 1.5; stroke-linecap: round; }
:root[data-theme="hc"] .karte-chart .chart-grid { stroke: #888; }
.karte-chart-figure figcaption { margin: .45em 0; font-size: .92em; line-height: 1.45; }
.chart-source { display: block; color: var(--muted); }
@media screen and (min-width: 701px) {
  body:has(.workspace) { height: 100dvh; }
  .workspace { min-height: 0; }
  .preview { overflow: auto; }
}
@media screen and (max-width: 700px) {
  .workspace { grid-template-columns: minmax(0, 1fr); align-items: start; }
  .sidebar { border-right: 0; border-bottom: 1px solid var(--line); padding: .85rem 1rem; }
  .list { overflow: visible; }
  .has-detail .sidebar, .list-only .preview { display: none; }
  .list-heading { display: block; }
  .list-back { display: flex; margin-bottom: 1rem; }
  .message { margin: 1rem auto; }
}
@media print {
  :root, :root[data-theme] {
    color-scheme: light;
    --bg: #fff;
    --panel: #fff;
    --ink: #000;
    --muted: #000;
    --line: #777;
    --line-strong: #000;
    --accent: #000;
  }
  .topbar, .sidebar, .sync-notice, .save-notice, .actions, button, input, select { display: none; }
  body, .workspace { display: block; min-height: 0; }
  .preview, .paper { padding: 0; border: 0; }
  article, pre { overflow: visible; }
  .paper { overflow-wrap: anywhere; }
  a { text-decoration: underline; }
  a:focus-visible { outline: none; box-shadow: none; }
  .paper :is(h1, h2, h3, h4, h5, h6) { break-after: avoid-page; }
  .karte-chart-figure { break-inside: avoid-page; }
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

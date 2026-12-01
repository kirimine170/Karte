export const css = `
:root {
  color-scheme: light;
  font: 14px/1.7 "メイリオ", "Hiragino Kaku Gothic ProN", system-ui, sans-serif;
  --bg: linear-gradient(180deg, #f9f9ff, #f5f4ff);
  --bar: #fff;
  --sidebar: #fbfaff;
  --paper: #fff;
  --text: #333344;
  --heading: #4b4b66;
  --muted: #5d5d77;
  --border: #dcd9ea;
  --accent: #7c3aed;
  --button-text: #fff;
  --selected: #eae4ff;
  --code: #f3f3ff;
}
:root[data-theme="dark"] {
  color-scheme: dark;
  --bg: linear-gradient(180deg, #111827, #0b0f14);
  --bar: #0f1720;
  --sidebar: #111827;
  --paper: #0f1720;
  --text: #e5e7eb;
  --heading: #f3f4ff;
  --muted: #b9bfd0;
  --border: #394258;
  --accent: #b9a2ff;
  --button-text: #161024;
  --selected: #30254a;
  --code: #1f1b33;
}
:root[data-theme="hc"] {
  --bg: #fff;
  --sidebar: #fff;
  --text: #000;
  --heading: #000;
  --muted: #000;
  --border: #000;
  --accent: #000;
  --selected: #e6e6e6;
  --code: #fff;
}
* { box-sizing: border-box; }
body { margin: 0; min-height: 100dvh; display: flex; flex-direction: column; color: var(--text); background: var(--bg); }
a { color: var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.topbar { background: var(--bar); border-bottom: 1px solid var(--border); }
.topbar nav, .controls, .controls form, .search {
  display: flex; align-items: center; gap: .5rem;
}
.topbar nav { justify-content: space-between; flex-wrap: wrap; padding: .75rem 1.25rem; gap: .75rem 1rem; }
.controls { flex-wrap: wrap; gap: .5rem 1rem; }
.brand { font-size: 1.5rem; font-weight: 750; text-decoration: none; }
input, select, button {
  font: inherit; color: inherit; background: var(--paper);
  border: 1px solid var(--border); border-radius: 6px; padding: .4rem .65rem;
}
button {
  border-color: var(--accent); background: var(--accent); color: var(--button-text);
  cursor: pointer; white-space: nowrap;
}
button.secondary { border-color: var(--border); background: var(--paper); color: var(--text); }
.workspace {
  display: grid; grid-template-columns: minmax(16rem, 22rem) minmax(0, 1fr);
  flex: 1;
}
.sidebar {
  padding: 1.25rem; background: var(--sidebar); border-right: 1px solid var(--border);
  display: flex; flex-direction: column; min-height: 0;
}
.sidebar label { display: block; margin-bottom: .35rem; }
.search input { flex: 1; width: 100%; min-width: 0; }
.sidebar h2 { margin: 1.25rem 0 .5rem; font-size: .95rem; color: var(--heading); }
.list { min-height: 0; overflow: auto; overflow-wrap: anywhere; }
.documents { list-style: none; margin: 0; padding: 3px; }
.documents li + li { margin-top: .25rem; }
.documents a {
  display: block; padding: .55rem .75rem; border-radius: 6px;
  border: 1px solid transparent; border-left-width: 3px;
  color: var(--text); text-decoration: none;
}
.documents a:hover { background: var(--selected); }
.documents a[aria-current="page"] { background: var(--selected); border-left-color: var(--accent); }
.doc-title, .doc-path { display: block; }
.doc-title { font-weight: 700; }
.doc-path { color: var(--muted); font-size: .85rem; }
.preview { padding: clamp(1rem, 3vw, 2.5rem); min-width: 0; overflow-wrap: anywhere; }
.paper, .message {
  background: var(--paper); border: 1px solid var(--border);
  border-radius: 10px; padding: clamp(1rem, 3vw, 2.25rem);
}
.message { max-width: 42rem; margin: 2rem auto; }
h1, article :is(h2, h3, h4, h5, h6) { color: var(--heading); line-height: 1.35; }
h1 { margin: 0 0 .75rem; font-size: clamp(1.45rem, 3vw, 2rem); }
.meta {
  display: flex; flex-wrap: wrap; gap: .25rem 1.25rem;
  color: var(--muted); font-size: .9rem; margin: .75rem 0 0;
}
.meta div { display: flex; flex-wrap: wrap; gap: .35rem; }
.meta dd { margin: 0; }
article { margin-top: 1.4rem; padding-top: .75rem; border-top: 1px solid var(--border); overflow-x: auto; }
pre { overflow: auto; background: var(--code); border: 1px solid var(--border); border-radius: 6px; padding: .8rem; }
:not(pre) > code { background: var(--code); padding: .1em .25em; }
blockquote { margin-inline: 0; padding-inline: 1rem; border-left: 3px solid var(--accent); }
table { border-collapse: collapse; }
td, th { padding: .35rem .65rem; border: 1px solid var(--border); }
th { background: var(--code); }
@media (min-width: 701px) {
  body:has(.workspace) { height: 100dvh; }
  .workspace { min-height: 0; }
  .preview { overflow: auto; }
}
@media (max-width: 700px) {
  .workspace { grid-template-columns: minmax(0, 1fr); }
  .sidebar { border-right: 0; border-bottom: 1px solid var(--border); padding: .85rem 1rem; }
  .list { max-height: 12rem; }
  .message { margin: 1rem; }
}
`;

import katex from "katex";
import MarkdownIt, { type StateBlock, type StateInline } from "markdown-it";
import { useCsv } from "./csv";
import { printPath } from "./layout";
import { mermaidPath, mermaidStart } from "./mermaid";

const mermaidOpen = '<div class="karte-mermaid" data-mermaid="';

export function noteScripts(html: string) {
  return html.includes(mermaidOpen) ? [printPath, mermaidPath, mermaidStart] : [printPath];
}

function dollarRun(source: string, start: number, limit: number) {
  let end = start;
  while (end < limit && source[end] === "$") end++;
  return end - start;
}

function mathEnd(source: string, start: number, limit: number, size: number) {
  for (let pos = start; pos < limit && source[pos] !== "\n"; pos++) {
    if (source[pos] === "\\" && source[pos + 1] !== "\n") {
      pos++;
      continue;
    }
    if (source[pos] !== "$") continue;
    const run = dollarRun(source, pos, limit);
    if (run === size) return pos;
    if (size === 1) break;
    pos += run - 1;
  }
  return -1;
}

function inlineMath(state: StateInline, silent: boolean) {
  const { src, pos, posMax } = state;
  const size = dollarRun(src, pos, posMax);
  if (!size) return false;
  const start = pos + size;
  const end = size <= 3 ? mathEnd(src, start, posMax, size) : -1;
  const content = end >= 0 ? src.slice(start, end).trim() : "";
  if (content) {
    if (!silent) state.push(size === 1 ? "math_inline" : "math_display", "", 0).content = content;
    state.pos = end + size;
  } else {
    if (!silent) state.pending += src.slice(pos, start);
    state.pos = start;
  }
  return true;
}

function blockMath(state: StateBlock, start: number, limit: number, silent: boolean) {
  const { src, bMarks, tShift, eMarks, sCount, blkIndent } = state;
  const from = bMarks[start] + tShift[start];
  const to = eMarks[start];
  const size = dollarRun(src, from, to);
  if (size < 2 || size > 3 || sCount[start] - blkIndent >= 4) return false;

  const openEnd = from + size;
  let last = start;
  let content: string;
  if (src.slice(openEnd, to).trim()) {
    let end = mathEnd(src, openEnd, to, size);
    while (end < 0 && last + 1 < limit) {
      last++;
      if (sCount[last] < blkIndent && !state.isEmpty(last)) return false;
      end = mathEnd(src, bMarks[last] + tShift[last], eMarks[last], size);
    }
    if (end < 0 || src.slice(end + size, eMarks[last]).trim()) return false;
    content = src.slice(openEnd, last === start ? end : to);
    if (last > start) {
      const lines = state.getLines(start + 1, last + 1, sCount[start], false);
      const suffixLength = eMarks[last] - end;
      content += "\n" + lines.slice(0, -suffixLength);
    }
  } else {
    let end = -1;
    for (last = start + 1; last < limit; last++) {
      if (sCount[last] < blkIndent && !state.isEmpty(last)) return false;
      if (sCount[last] - blkIndent >= 4) continue;
      end = mathEnd(src, bMarks[last] + tShift[last], eMarks[last], size);
      if (end >= 0 && !src.slice(end + size, eMarks[last]).trim()) break;
    }
    if (last === limit) return false;
    const lines = state.getLines(start + 1, last + 1, sCount[start], false);
    content = lines.slice(0, -(eMarks[last] - end));
  }
  content = content.trim();
  if (!content) return false;
  if (silent) return true;
  const next = last + 1;
  const token = state.push("math_block", "", 0);
  token.content = content;
  token.map = [start, next];
  state.line = next;
  return true;
}

function mathMarkup(content: string, displayMode: boolean) {
  // KaTeX adds style attributes to some MathML nodes and to its error message.
  return katex.renderToString(content, {
    displayMode, throwOnError: false, trust: false, output: "mathml",
    strict: "warn", maxSize: 500, maxExpand: 1000,
  }).replace(/ style="[^"]*"/g, "");
}

export const markdown = new MarkdownIt({ html: false });
markdown.disable("image");
markdown.core.ruler.after("block", "table_alignment", state => {
  for (const token of state.tokens) {
    if (token.type !== "th_open" && token.type !== "td_open") continue;
    const style = token.attrGet("style");
    const align = typeof style === "string" ? /^text-align:(left|center|right)$/.exec(style)?.[1] : undefined;
    if (align) token.attrs = [["class", "align-" + align]];
  }
});
useCsv(markdown);
markdown.validateLink = href => {
  try {
    const url = new URL(href, "https://karte.invalid/");
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

markdown.inline.ruler.before("text", "math_inline", inlineMath);
markdown.block.ruler.before("fence", "math_block", blockMath, { alt: ["paragraph", "reference", "blockquote", "list"] });
markdown.renderer.rules.math_inline = (tokens, index) =>
  `<span class="karte-math-inline">${mathMarkup(tokens[index].content, false)}</span>`;
markdown.renderer.rules.math_display = (tokens, index) =>
  `<span class="karte-math-display">${mathMarkup(tokens[index].content, true)}</span>`;
markdown.renderer.rules.math_block = (tokens, index) =>
  `<div class="karte-math-display">${mathMarkup(tokens[index].content, true)}</div>\n`;

const fence = markdown.renderer.rules.fence!;
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index];
  if (token.info.trim().toLowerCase() !== "mermaid") return fence(tokens, index, options, env, renderer);
  const source = markdown.utils.escapeHtml(token.content);
  return `${mermaidOpen}${source}"><pre class="karte-mermaid-source">${source}</pre></div>\n`;
};

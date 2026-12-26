import type { MarkdownIt, Token } from "markdown-it";
import { safeCsvPath, sharedCsvPath } from "../csv";
import { levels, webScope } from "../policy";

const maxRows = 500;
const maxColumns = 50;
const maxImports = 12;
const missing = "CSV が見つからないか，表示できません．";
const invalid = "CSV の形式を確認してください．";
const tooLarge = "CSV のサイズが大きすぎます．";
const tooMany = "CSV の行や列が多すぎます．";

type CsvImport = { path: string; select?: string };
interface Note { body: string; relative_path: string; sensitivity: string }
interface CsvFile { body: string | null; issue: "size" | "format" | null }

function directive(line: string): CsvImport | undefined {
  const simple = /^@import\s+(\S+\.csv)\s*$/i.exec(line);
  if (simple) return { path: simple[1] };
  const args = /^@import\((.*?)\)\s*$/.exec(line)?.[1];
  if (args === undefined) return;
  const values = new Map(Array.from(args.matchAll(/([a-zA-Z_][a-zA-Z0-9_]*)\s*=\s*"([^"]*)"/g),
    ([, key, value]) => [key, value]));
  const path = values.get("path");
  if (values.get("type") === "csv" && path) return { path, select: values.get("select") };
}

function pathsFor(path: string, note: string) {
  if (path.length > 1024 || !safeCsvPath(path)) return [];
  if (path.startsWith("content/")) return [path].filter(sharedCsvPath);
  const relative = note.slice(0, note.lastIndexOf("/") + 1) + path;
  return (path.startsWith("data/csv/") ? ["content/" + path, relative] : [relative]).filter(sharedCsvPath);
}

function csvRows(body: string): string[][] | string {
  const text = body.replace(/\r\n/g, "\n");
  const cell = /(?:"((?:[^"]|"")*)"|([^",\n\r]*))(?=[,\n]|$)/y;
  const rows: string[][] = [];
  let pos = 0;
  while (pos < text.length) {
    if (text[pos] === "\n") {
      pos++;
      continue;
    }
    const row = [];
    for (;;) {
      cell.lastIndex = pos;
      const match = cell.exec(text);
      if (!match) return invalid;
      row.push(match[1] === undefined ? match[2] : match[1].replace(/""/g, '"'));
      if (row.length > maxColumns) return tooMany;
      pos = cell.lastIndex;
      if (text[pos++] !== ",") break;
    }
    rows.push(row);
    if (rows.length > maxRows + 1) return tooMany;
    if (row.length !== rows[0].length) return invalid;
  }
  return rows.length ? rows : invalid;
}

function table(body: string, select: string | undefined, escape: (value: string) => string) {
  const rows = csvRows(body);
  if (typeof rows === "string") return rows;
  const [head, ...data] = rows;
  const indexes = select?.trim() ? select.split(",").map(name => head.indexOf(name.trim())).filter(index => index >= 0)
    : head.map((_, index) => index);
  if (!indexes.length) return "指定された列が CSV にありません．";
  if (indexes.length > maxColumns) return tooMany;
  const row = (values: string[], tag: "th" | "td") =>
    "<tr>" + indexes.map(index => `<${tag}>${escape(values[index])}</${tag}>`).join("") + "</tr>";
  return `<table class="csv"><thead>${row(head, "th")}</thead><tbody>${data.map(values => row(values, "td")).join("")}</tbody></table>\n`;
}

export function useCsv(markdown: MarkdownIt) {
  // Inline parsing consumes code spans before examining anything inside them.
  markdown.inline.ruler.before("text", "csv_import", (state, silent) => {
    if (silent || state.linkLevel || !state.src.startsWith("@import", state.pos)) return false;
    const start = state.pos ? state.src.lastIndexOf("\n", state.pos - 1) + 1 : 0;
    if (!/^[ \t]*$/.test(state.src.slice(start, state.pos))) return false;
    const newline = state.src.indexOf("\n", state.pos);
    const end = newline < 0 ? state.posMax : Math.min(newline, state.posMax);
    const line = state.src.slice(state.pos, end);
    const request = directive(line);
    if (!request) return false;
    const token = state.push("csv_import", "", 0);
    token.content = line;
    token.meta = request;
    state.pos = end;
    return true;
  });
  markdown.renderer.rules.csv_import = (tokens, index) => markdown.utils.escapeHtml(tokens[index].content);
  markdown.renderer.rules.csv_block = (tokens, index) => tokens[index].content;
}

export async function renderNote(markdown: MarkdownIt, db: D1Database, root: string, note: Note) {
  const env = {};
  const tokens = markdown.parse(note.body, env);
  const output: Token[] = [];
  const requests: Promise<void>[] = [];
  const scope = webScope("read")!;
  const allowed = scope.levels.filter(level => levels.indexOf(level) <= levels.indexOf(note.sensitivity));

  async function load({ path, select }: CsvImport) {
    for (const candidate of pathsFor(path, note.relative_path)) {
      // Count all matching files before checking sensitivity so an ambiguous path never resolves.
      const { results } = await db.prepare(`SELECT
          CASE WHEN sensitivity IN (SELECT value FROM json_each(?1)) THEN body END AS body,
          CASE WHEN sensitivity IN (SELECT value FROM json_each(?1)) THEN issue END AS issue
        FROM csv_files JOIN sync_state ON scan_generation = generation
        WHERE path = ?2 AND root_id = ?3 AND scanning = 0 AND rebuild = 0 LIMIT 2`)
        .bind(JSON.stringify(allowed), candidate, root).all<CsvFile>();
      if (!results.length) continue;
      if (results.length !== 1) return missing;
      const { body, issue } = results[0];
      if (issue) return issue === "size" ? tooLarge : invalid;
      return body === null ? missing : table(body, select, markdown.utils.escapeHtml);
    }
    return missing;
  }

  for (let i = 0; i < tokens.length; i++) {
    const open = tokens[i];
    const inline = tokens[i + 1];
    const close = tokens[i + 2];
    if (open.type !== "paragraph_open" || !inline.children?.some(token => token.type === "csv_import")) {
      output.push(open);
      continue;
    }
    i += 2;
    let children: Token[] = [];
    let depth = 0;
    const isBreak = (token: Token) => token.type === "softbreak" || token.type === "hardbreak";
    const paragraph = () => {
      if (children.length) {
        output.push(open, Object.assign(Object.create(Object.getPrototypeOf(inline)), inline, { children }), close);
      }
      children = [];
    };

    for (const [index, token] of inline.children.entries()) {
      if (index > 0 && inline.children[index - 1].type === "csv_block" && isBreak(token)) continue;
      depth += token.nesting;
      if (token.type !== "csv_import" || depth !== 0) {
        children.push(token);
        continue;
      }
      if (children.length && isBreak(children.at(-1)!)) children.pop();
      paragraph();
      const block = Object.assign(token, { type: "csv_block", block: true,
        content: "<p>1つの文書に表示できる CSV は 12 件までです．</p>\n" });
      output.push(block);
      if (requests.length < maxImports) {
        requests.push(load(token.meta as CsvImport).catch(() => missing).then(html => {
          block.content = html.startsWith("<table") ? html : `<p>${html}</p>\n`;
        }));
      }
    }
    paragraph();
  }
  await Promise.all(requests);
  return markdown.renderer.render(output, markdown.options, env);
}

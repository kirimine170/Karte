import MarkdownIt from "markdown-it";
import { parseDocument, Scalar } from "yaml";
import { memberPattern } from "./policy-schema.mjs";
import type { Grant } from "./policy";
import { trim, type Env } from "./shared";
import { yamlHeader } from "./sync/document";
import { slugPattern, validDate } from "./tools";
import { checkBody, checkMember, denied, invalid, saveDocument, WriteError } from "./writes";

interface Section {
  heading: string;
  content: string;
}

interface Replacement {
  old: string;
  new: string;
}

export interface EditArgs {
  member_id: string;
  doc_id: string;
  base_sha256: string;
  change_summary: string;
  replace_section?: Section;
  replace_text?: Replacement;
}

const member = memberPattern.slice(1, -1);
const noteID = new RegExp(`^note-(${member}):(${slugPattern.slice(1, -1)})$(?![\\s\\S])`);
const reportID = new RegExp(`^report-(${member})-([0-9]{4}-[0-9]{2}-[0-9]{2})$(?![\\s\\S])`);
const markdown = new MarkdownIt();
const lineEnding = /(?:\r\n|\n|\r)$/;

function checkMatches(count: number) {
  if (count !== 1) {
    throw new WriteError("invalid", count === 0 ? "edit_no_match" : "edit_ambiguous", undefined, `一致は${count}件です。`);
  }
}

function replaceText(body: string, replacement: Replacement) {
  const first = body.indexOf(replacement.old);
  let count = 0;
  for (let at = first; at !== -1; at = body.indexOf(replacement.old, at + 1)) count++;
  checkMatches(count);
  return body.slice(0, first) + replacement.new + body.slice(first + replacement.old.length);
}

function replaceSection(body: string, section: Section) {
  const lines = body.match(/[^\r\n]*(?:\r\n|\n|\r)|[^\r\n]+$/g) ?? [];
  const headings = markdown.parse(body, {}).flatMap(token => {
    if (token.type !== "heading_open" || token.level !== 0 || !token.map) return [];
    const [start, end] = token.map;
    return [{ start, end, level: Number(token.tag.slice(1)), atx: token.markup.startsWith("#") }];
  });
  const matches = headings.filter(heading =>
    heading.atx && lines[heading.start].replace(lineEnding, "") === section.heading);
  checkMatches(matches.length);
  const heading = matches[0];
  let start = heading.end;
  const boundary = headings.find(next => next.start > heading.start && next.level <= heading.level)?.start ?? lines.length;
  let end = boundary;
  while (start < end && !trim(lines[start])) start++;
  while (end > start && !trim(lines[end - 1])) end--;

  const eol = lineEnding.exec(lines[heading.start])?.[0];
  let content = section.content;
  if (content) {
    if (!eol) content = "\n" + content;
    if (!lineEnding.test(content) && (end < lines.length || lineEnding.test(lines.at(-1) ?? ""))) {
      content += eol ?? "\n";
    }
  }
  return lines.slice(0, start).join("") + content + lines.slice(end).join("");
}

export async function edit(
  env: Env, actor: string, linkedMember: string | null, grant: Grant, args: EditArgs, onPath: (path: string) => void,
) {
  if (!grant.capabilities?.includes("write")) throw denied();
  const note = noteID.exec(args.doc_id);
  const report = reportID.exec(args.doc_id);
  if (!note && (!report || !validDate(report[2]))) throw invalid();
  const [, owner, key] = (note ?? report)!;
  if (owner !== args.member_id) throw new WriteError("denied", "member_mismatch");
  await checkMember(env, actor, linkedMember, owner);

  const saved = await saveDocument(env, grant, note ? "note" : "report", owner, key, args.base_sha256, onPath, before => {
    if (!before) throw invalid();
    const body = args.replace_section
      ? replaceSection(before.rawBody, args.replace_section)
      : replaceText(before.rawBody, args.replace_text!);
    checkBody(body);
    const header = parseDocument(yamlHeader(before.header), { merge: true, customTags: ["timestamp"] });
    const previous = typeof before.data.updated_at === "string" ? Date.parse(before.data.updated_at) : NaN;
    header.set("updated_at", new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString());
    const summary = new Scalar(trim(args.change_summary));
    summary.type = Scalar.QUOTE_DOUBLE;
    header.set("change_summary", summary);
    return "---\n" + header.toString({ lineWidth: 0, directives: false }) + "---\n" + body;
  });
  return { ...saved, action: "edited" };
}

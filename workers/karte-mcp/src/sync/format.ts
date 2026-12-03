import { stringify } from "yaml";

const reserved = new Set(["title", "tags", "theme", "marp", "doc_id", "printout"]);
const papers = new Set(["A0", "A1", "A2", "A3", "A4", "A5", "A6", "B0", "B1", "B2", "B3", "B4", "B5", "B6"]);

function escapeYAMLString(value: string) {
  return value
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "\\r")
    .replaceAll("\n", "\\n")
    .replaceAll("\t", "\\t");
}

function quoted(key: string, value: string) {
  return `${key}: "${escapeYAMLString(value)}"`;
}

export function normalizePrintout(value: unknown) {
  const name = typeof value === "string" ? value.trim() : "";
  if (!name || name.toLowerCase() === "infinite") return "infinite";
  const paper = name.toUpperCase();
  return papers.has(paper) ? paper : "infinite";
}

export function normalizeTags(value: unknown) {
  const parts = Array.isArray(value) ? value.map(item => String(item)) :
    typeof value === "string" ? value.split(",") : [];
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    const tag = part.replaceAll("\u3000", " ").replace(/\s+/g, " ").trim();
    if (tag && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

function sortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortValue);
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      sorted[key] = sortValue((value as Record<string, unknown>)[key]);
    }
    return sorted;
  }
  return value;
}

export function formatFrontMatter(data: Record<string, unknown>) {
  const lines = ["---"];
  if (typeof data.title === "string" && data.title) lines.push(quoted("title", data.title));
  const tags = normalizeTags(data.tags);
  if (tags.length) lines.push(quoted("tags", tags.join(", ")));
  if (typeof data.theme === "string" && data.theme) lines.push(quoted("theme", data.theme));
  if (data.marp === true) lines.push("marp: true");
  if (typeof data.doc_id === "string" && data.doc_id) lines.push(quoted("doc_id", data.doc_id));
  lines.push(quoted("printout", normalizePrintout(data.printout)));
  for (const key of Object.keys(data).filter(name => !reserved.has(name)).sort()) {
    const value = data[key];
    if (typeof value === "string") {
      lines.push(quoted(key, value));
      continue;
    }
    lines.push(stringify({ [key]: sortValue(value) }, { indent: 4, lineWidth: 0 }).trimEnd());
  }
  lines.push("---");
  return lines.join("\n") + "\n";
}

export function formatDocument(data: Record<string, unknown>, body: string) {
  return formatFrontMatter(data) + body;
}

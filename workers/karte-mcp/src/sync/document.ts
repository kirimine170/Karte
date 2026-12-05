import { parse } from "yaml";
import { levels, projectPattern } from "../policy";
import { decode, lower, normalize, now, object, sha256, strings, trim } from "../shared";
import type { DriveFile } from "../drive/access";

export const reservedID = /^decision-[a-f0-9]{64}$/;

export const yamlHeader = (header: string) => header.replace(/(\w+):(".*?")/g, "$1: $2");

export function frontmatter(source: string) {
  const match = /^---[\t\n\f\r ]*\n([\s\S]*?)\n---[\t\f\r ]*(?:\n|$)/.exec(source);
  if (!match) return;
  try {
    const data: unknown = parse(yamlHeader(match[1]), {
      merge: true,
      customTags: ["timestamp"],
      logLevel: "silent",
      maxAliasCount: 25,
    });
    if (object(data)) {
      // Edits need the exact body. Keep the existing blank line handling for the index.
      const rawBody = source.slice(match[0].length);
      return { data, header: match[1], rawBody, body: rawBody.replace(/^[\t\n\f\r ]*(?:\n|$)/, "") };
    }
  } catch {
    return;
  }
}

const text = (value: unknown) => typeof value === "string" ? value : "";

export function excludedDocument(name: string, source: string) {
  return name.startsWith("ephy-v2-") || source.includes("runtime_record:") || source.includes("karte-v2:item");
}

export function inboxPath(path: string) {
  const value = lower(path);
  return value === "content/inbox" || value.startsWith("content/inbox/");
}

export function inboxMessage(path: string) {
  const parts = path.split("/");
  return parts.length > 2 && parts.at(-1) === "message.md" && !parts.slice(2, -1).some(part => lower(part) === "attachments");
}

export async function documentWrites(db: D1Database, file: DriveFile, path: string, bytes: ArrayBuffer, generation: number,
  prepared?: { parsed: NonNullable<ReturnType<typeof frontmatter>>; hash: string },
) {
  const inInbox = inboxPath(path);
  if (inInbox && !inboxMessage(path)) return "inbox_excluded";
  const parts = path.split("/");
  const name = parts[parts.length - 1];
  let parsed = prepared?.parsed;
  if (!parsed) {
    const source = decode(bytes);
    if (!inInbox && excludedDocument(name, source)) return "v2_record_excluded";
    parsed = frontmatter(source);
  }
  if (!parsed) return "invalid_frontmatter";
  const { data, body } = parsed;
  const sender = inInbox && object(data.from) ? text(data.from.id) : null;
  if (inInbox && !sender) return "missing_sender";
  if (data.tags != null && typeof data.tags !== "string" && !strings(data.tags)) return "invalid_frontmatter";
  const id = trim(text(data.doc_id));
  if (!id) return "missing_doc_id";
  if (reservedID.test(id)) return "reserved_doc_id";
  const projectPath = parts.length >= 5 && parts[1] === "projects";
  const project = normalize(text(data.project)) || (projectPath ? lower(parts[2]) : "legacy");
  const kind = normalize(text(data.kind)) || (projectPath ? lower(parts[3]) : "note");
  if (!projectPattern.test(project) || !trim(kind)) return "invalid_classification";
  const sensitivity = normalize(text(data.sensitivity)) || "internal";
  if (!levels.includes(sensitivity)) return "invalid_sensitivity";
  const title = trim(text(data.title)) || name.slice(0, -3);
  const tagText = Array.isArray(data.tags) ? data.tags.join(",") : text(data.tags);
  const tags = [...new Set(tagText.split(",").map(tag => trim(tag.replace(/\p{White_Space}+/gu, " "))).filter(Boolean))];
  const updated = new Date(file.modifiedTime ?? 0).toISOString().replace(/\.\d{3}Z$/, "Z");
  const status = data.status === "superseded" ? "superseded" : "active";
  const supersededBy = status === "superseded" ? trim(text(data.superseded_by)) || null : null;
  return [
    db.prepare(`INSERT OR REPLACE INTO docs
      (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256,
       md5, size, body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation, sender_id, status, superseded_by)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(file.id, path, id, title, project, kind, sensitivity, JSON.stringify(tags), updated, prepared?.hash ?? await sha256(bytes),
        file.md5Checksum ?? "", bytes.byteLength, body, lower(title), lower(tags.join(" ")),
        JSON.stringify(tags.map(normalize).filter(tag => tag !== "*")), project, kind, now(), generation, sender, status, supersededBy),
    db.prepare("INSERT INTO search_bodies VALUES (?, ?)").bind(file.id, lower(body)),
  ];
}

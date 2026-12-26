import { resolve } from "./policy";
import { lower, trim } from "./shared";

interface Row {
  doc_id: string;
  title: string;
  project: string;
  kind: string;
  tags: string;
  sensitivity: string;
  path: string;
  updated_at: string;
  sha256: string;
  body: string;
  score: number;
  status: string;
  superseded_by: string | null;
}

export type Scope = NonNullable<ReturnType<typeof resolve>>;
const fields = "doc_id, title, project, kind, tags, sensitivity, path, updated_at, sha256, body, status, superseded_by";
function visible(alias: "d" | "other") {
  return `((lower(${alias}.path) <> 'content/inbox' AND lower(${alias}.path) NOT LIKE 'content/inbox/%')
    OR ${alias}.sender_id = ?6)`;
}

const uniqueID = `(SELECT count(*) FROM docs AS other WHERE other.doc_id = d.doc_id AND ${visible("other")}) = 1`;

function filter(scope: Scope, sender: string | null = null) {
  return [
    `${visible("d")}
      AND sensitivity IN (SELECT value FROM json_each(?1))
      AND (?2 IS NULL OR project IN (SELECT value FROM json_each(?2)))
      AND NOT EXISTS (SELECT 1 FROM json_each(?3) WHERE value NOT IN (SELECT value FROM json_each(d.policy_tags)))
      AND NOT EXISTS (SELECT 1 FROM json_each(?4) WHERE value IN (SELECT value FROM json_each(d.policy_tags)))
      AND (json_array_length(?5) = 0 OR EXISTS (
        SELECT 1 FROM json_each(?5) WHERE value IN (SELECT value FROM json_each(d.policy_tags))))`,
    [JSON.stringify(scope.levels), scope.projects && JSON.stringify(scope.projects),
      JSON.stringify(scope.requested), JSON.stringify(scope.denied), JSON.stringify(scope.allowed), sender],
  ] as const;
}

export function readableDocument(scope: Scope, id: string, sender?: string) {
  const [where, params] = filter(scope, sender);
  return { where: `d.doc_id = ?7 AND ${where} AND ${uniqueID}`, params: [...params, id] };
}

function metadata(row: Row) {
  const { doc_id, title, project, kind, tags, sensitivity, path, updated_at, sha256 } = row;
  return { doc_id, title, project, kind, tags: JSON.parse(tags), sensitivity, relative_path: path, updated_at, sha256,
    ...(row.status === "superseded" && { status: row.status, superseded_by: row.superseded_by }),
  };
}

function provenance(row: Row) {
  return [{ type: "canonical", reference: row.path, sha256: row.sha256 }];
}

function snippet(body: string, needles: string[]) {
  const normalized = body.replace(/\r\n/g, "\n");
  let start = 0;
  let selected = body;
  while (start <= normalized.length) {
    const end = normalized.indexOf("\n\n", start);
    const paragraph = normalized.slice(start, end === -1 ? undefined : end);
    const folded = lower(paragraph);
    if (needles.some(needle => folded.includes(needle))) {
      selected = paragraph;
      break;
    }
    if (end === -1) break;
    start = end + 2;
  }
  const value = trim(selected);
  let count = 0;
  let cutoff = 0;
  for (const rune of value) {
    if (++count === 321) return trim(value.slice(0, cutoff)) + "…";
    if (count < 320) cutoff += rune.length;
  }
  return value;
}

function ranking(scope: Scope, query: string, sender?: string, includeSuperseded = true) {
  const phrase = lower(trim(query));
  const tokens = [...new Set(phrase.split(/[\p{White_Space}\p{P}\p{S}]+/u).filter(Boolean))];
  const [where, params] = filter(scope, sender);
  const ranked = `
    WITH ranked AS MATERIALIZED (
      SELECT d.drive_file_id, d.doc_id,
        8 * (instr(title_lower, ?7) > 0) + 5 * (instr(tags_lower, ?7) > 0)
        + 3 * (instr(body_lower, ?7) > 0)
        + coalesce((SELECT sum(3 * (instr(title_lower, value) > 0)
            + 2 * (instr(tags_lower, value) > 0) + (instr(body_lower, value) > 0)
            + (instr(project_lower, value) > 0 OR instr(kind_lower, value) > 0))
          FROM json_each(?8)), 0) AS score
      FROM docs d JOIN search_bodies b ON b.drive_file_id = d.drive_file_id
      WHERE ${where} AND ${uniqueID}${includeSuperseded ? "" : " AND d.status = 'active'"}
    )
  `;
  return { ranked, params: [...params, phrase, JSON.stringify(tokens)], needles: [phrase, ...tokens] };
}

type ListRow = Pick<Row, "doc_id" | "title" | "path" | "project" | "kind" | "sensitivity" | "updated_at">;
const listFields = "d.doc_id, d.title, d.path, d.project, d.kind, d.sensitivity, d.updated_at";
export const webSearchLimit = 20;
export const webRecentLimit = 50;
export const webQueryLimit = 500;

export async function listDocuments(db: D1Database, scope: Scope | undefined, query: string) {
  if (!scope) return { status: "denied", results: [] };
  if (!scope.canonical) return { status: "ok", results: [] };

  if (query) {
    const { ranked, params } = ranking(scope, query);
    const { results } = await db.prepare(`${ranked}
      SELECT ${listFields} FROM ranked JOIN docs d USING (drive_file_id)
      WHERE score > 0 ORDER BY score DESC, d.doc_id LIMIT ${webSearchLimit}
    `).bind(...params).all<ListRow>();
    return { status: "ok", results };
  }

  const [where, params] = filter(scope);
  const { results } = await db.prepare(`
    SELECT ${listFields} FROM docs d WHERE ${where} AND ${uniqueID}
    ORDER BY d.updated_at DESC, d.doc_id LIMIT ${webRecentLimit}
  `).bind(...params).all<ListRow>();
  return { status: "ok", results };
}

export async function search(db: D1Database, scope: Scope | undefined, query: string, topK: number, sender: string, includeSuperseded = false) {
  const diagnostics: [] = [];
  if (!scope) return { status: "denied", results: [], diagnostics };
  if (!scope.canonical) return { status: "ok", results: [], diagnostics };
  const { ranked, params, needles } = ranking(scope, query, sender, includeSuperseded);
  const { results } = await db.prepare(`${ranked}
    SELECT ${fields}, score FROM docs
    JOIN (SELECT drive_file_id, score FROM ranked WHERE score > 0 ORDER BY score DESC, doc_id LIMIT ?9)
      USING (drive_file_id)
    ORDER BY score DESC, doc_id
  `).bind(...params, topK).all<Row>();
  return { status: "ok", results: results.map(row => ({
    ...metadata(row), snippet: snippet(row.body, needles), score: row.score, provenance: provenance(row),
  })), diagnostics };
}

export async function read(db: D1Database, scope: Scope | undefined, id: string, sender?: string) {
  const row = scope?.canonical ? await (async () => {
    const { where, params } = readableDocument(scope, id, sender);
    return db.prepare(`SELECT ${fields} FROM docs d WHERE ${where}`)
      .bind(...params).first<Row>();
  })() : null;
  return {
    status: row ? "ok" : "denied",
    document: row ? { ...metadata(row), body: row.body, provenance: provenance(row) } : null,
    diagnostics: [],
  };
}

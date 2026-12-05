import { readableDocument, type Scope } from "./documents";

const retention = 50;

interface Snapshot {
  hash: string;
  member: string;
  actor: string | null;
  summary: string | null;
  time: string;
  source: string;
}

export function historyWrites(db: D1Database, id: string, after: Snapshot, before?: Snapshot) {
  const columns = "(doc_id, version, sha256, member_id, actor, change_summary, created_at, content)";
  const values = ({ hash, member, actor, summary, time, source }: Snapshot) =>
    [hash, member, actor, summary, time, source];
  const writes = before ? [db.prepare(`INSERT INTO doc_history ${columns}
    SELECT ?1, 1, ?2, ?3, ?4, ?5, ?6, ?7
    WHERE NOT EXISTS (SELECT 1 FROM doc_history WHERE doc_id = ?1)`).bind(id, ...values(before))] : [];
  return [
    ...writes,
    db.prepare(`INSERT INTO doc_history ${columns}
      SELECT ?1, coalesce(max(version), 0) + 1, ?2, ?3, ?4, ?5, ?6, ?7
      FROM doc_history WHERE doc_id = ?1`).bind(id, ...values(after)),
    db.prepare(`DELETE FROM doc_history WHERE doc_id = ?1 AND version <=
      (SELECT max(version) - ?2 FROM doc_history WHERE doc_id = ?1)`).bind(id, retention),
  ];
}

interface HistoryArgs {
  doc_id: string;
  version?: number;
  limit?: number;
}

interface Revision {
  version: number;
  sha256: string;
  created_at: string;
  member_id: string;
  change_summary: string | null;
  content?: string;
}

export async function history(db: D1Database, scope: Scope | undefined, sender: string, args: HistoryArgs) {
  const denied = { status: "denied", results: [] };
  if (!scope?.canonical) return denied;
  const { where, params } = readableDocument(scope, args.doc_id, sender);
  const detail = args.version !== undefined;
  // The left join preserves authorized documents without history.
  // Inbox entries cannot have revisions from the writer.
  const { results } = await db.prepare(`
    SELECT h.version, h.sha256, h.created_at, h.member_id, h.change_summary${detail ? ", h.content" : ""}
    FROM docs d LEFT JOIN doc_history h ON h.doc_id = d.doc_id AND d.sender_id IS NULL
      AND (?8 IS NULL OR h.version = ?8)
    WHERE ${where}
    ORDER BY h.version DESC LIMIT ?9
  `).bind(...params, args.version ?? null, detail ? 1 : args.limit ?? 20).all<Revision | { version: null }>();
  if (!results.length) return denied;
  const revisions = results.filter(row => row.version !== null);
  if (!detail) return { status: "ok", results: revisions, ...(!revisions.length && { code: "no_history" }) };
  if (!revisions.length) return { status: "not_found", code: "version_not_found", revision: null };
  return { status: "ok", revision: revisions[0] };
}

import { parseDocument, Scalar, type Document } from "yaml";
import { memberPattern } from "./policy-schema.mjs";
import type { Grant } from "./policy";
import { trim, type Env } from "./shared";
import { yamlHeader } from "./sync/document";
import { slugPattern, validDate } from "./tools";
import { checkMember, denied, invalid, saveDocument, WriteError, type CurrentDocument } from "./writes";

export interface ChangeArgs {
  member_id: string;
  doc_id: string;
  base_sha256: string;
  change_summary: string;
}

const member = memberPattern.slice(1, -1);
const noteID = new RegExp(`^note-(${member}):(${slugPattern.slice(1, -1)})$(?![\\s\\S])`);
const reportID = new RegExp(`^report-(${member})-([0-9]{4}-[0-9]{2}-[0-9]{2})$(?![\\s\\S])`);

export async function changeDocument(
  env: Env, actor: string, linkedMember: string | null, grant: Grant, args: ChangeArgs, onPath: (path: string) => void,
  format: (before: CurrentDocument) => string | Promise<string>,
) {
  if (!grant.capabilities?.includes("write")) throw denied();
  const note = noteID.exec(args.doc_id);
  const report = reportID.exec(args.doc_id);
  if (!note && (!report || !validDate(report[2]))) throw invalid();
  const [, owner, key] = (note ?? report)!;
  if (owner !== args.member_id) throw new WriteError("denied", "member_mismatch");
  await checkMember(env, actor, linkedMember, owner);

  return saveDocument(env, actor, grant, note ? "note" : "report", owner, key, args.base_sha256, onPath, before => {
    if (!before) throw invalid();
    return format(before);
  });
}

export function updateHeader(before: CurrentDocument, reason: string, body: string, update?: (header: Document) => void) {
  const header = parseDocument(yamlHeader(before.header), { merge: true, customTags: ["timestamp"] });
  const previous = typeof before.data.updated_at === "string" ? Date.parse(before.data.updated_at) : NaN;
  header.set("updated_at", new Date(Math.max(Date.now(), Number.isFinite(previous) ? previous + 1 : 0)).toISOString());
  const summary = new Scalar(trim(reason));
  summary.type = Scalar.QUOTE_DOUBLE;
  header.set("change_summary", summary);
  update?.(header);
  return "---\n" + header.toString({ lineWidth: 0, directives: false }) + "---\n" + body;
}

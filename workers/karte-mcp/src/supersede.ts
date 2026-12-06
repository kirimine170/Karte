import { changeDocument, updateHeader, type ChangeArgs } from "./change";
import { readableDocument } from "./documents";
import { resolve, type Grant } from "./policy";
import type { Env } from "./shared";
import { denied, invalid } from "./writes";

export interface SupersedeArgs extends ChangeArgs {
  superseded_by?: string;
  undo?: boolean;
}

export async function supersede(
  env: Env, actor: string, linkedMember: string | null, grant: Grant, args: SupersedeArgs, onPath: (path: string) => void,
) {
  const target = args.superseded_by;
  if ((args.undo ? target !== undefined : !target) || target === args.doc_id) throw invalid();
  const saved = await changeDocument(env, actor, linkedMember, grant, args, onPath, async before => {
    if (target) {
      const scope = resolve(grant, "read", [], [], grant.sensitivity_ceiling);
      if (!scope?.canonical) throw denied();
      const { where, params } = readableDocument(scope, target, actor);
      const replacement = await env.DB.prepare(`SELECT status FROM docs d WHERE ${where}`).bind(...params).first<string>("status");
      if (!replacement) throw denied();
      if (replacement === "superseded" || await env.DB.prepare(
        "SELECT 1 FROM docs WHERE status = 'superseded' AND superseded_by = ? LIMIT 1",
      ).bind(args.doc_id).first()) throw invalid();
    }
    return updateHeader(before, args.change_summary, before.rawBody, header => {
      header.set("status", target ? "superseded" : "active");
      header.set("superseded_by", target ?? null);
    });
  });
  return { ...saved, action: target ? "superseded" : "restored" };
}

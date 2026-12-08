import { Budget, DriveError, folderMime, maxDownloadBytes, type DriveAccess, type DriveFile } from "./drive/access";
import { connectDrive } from "./drive/connect";
import { historyWrites } from "./history";
import { levels, resolve, type Grant } from "./policy";
import { decode, encode, lower, normalize, sha256, strings, trim, type Env } from "./shared";
import { documentWrites, excludedDocument, frontmatter } from "./sync/document";
import { formatDocument } from "./sync/format";
import { bodyLimit } from "./tools";

export type Kind = "report" | "note";
export interface WriteArgs {
  member_id: string;
  date?: string;
  slug?: string;
  title?: string;
  content: string;
  sensitivity?: string;
  tags?: string[];
  base_sha256?: string;
  change_summary?: string;
}

export class WriteError extends Error {
  constructor(readonly status: string, readonly code: string, readonly sha256?: string, readonly reason?: string) {
    super(code);
  }

  payload() {
    return { status: this.status, code: this.code, sha256: this.sha256, reason: this.reason };
  }
}

export const invalid = () => new WriteError("invalid", "invalid_arguments");
export const denied = () => new WriteError("denied", "unauthorized");
const conflict = (hash?: string) => new WriteError("conflict", "conflict", hash);
const busy = () => new WriteError("busy", "busy");
const tagValue = (tag: string) => lower(trim(tag.replace(/\p{White_Space}+/gu, " ")));

function permitted(grant: Grant, sensitivity: string, tags: string[]) {
  const scope = resolve(grant, "write", ["agents"], [], sensitivity);
  const normalized = tags.map(normalize).filter(tag => tag !== "*");
  return scope?.canonical && scope.levels.includes(sensitivity) &&
    (scope.projects === null || scope.projects.includes("agents")) &&
    !scope.denied.some(tag => normalized.includes(tag)) &&
    (!scope.allowed.length || scope.allowed.some(tag => normalized.includes(tag)));
}

function child(file: DriveFile, parent: string, name: string) {
  return !file.trashed && file.name === name && file.parents?.includes(parent);
}

async function find(drive: DriveAccess, parent: string, name: string) {
  let match: DriveFile | undefined;
  let token: string | undefined;
  do {
    const page = await drive.namedChildren(parent, name, token);
    for (const file of page.files ?? []) {
      if (!child(file, parent, name)) continue;
      if (match) throw conflict();
      match = file;
    }
    token = page.nextPageToken;
  } while (token);
  return match;
}

async function folder(db: D1Database, drive: DriveAccess, path: string, parent: string, name: string, create: boolean) {
  const cached = await db.prepare("SELECT id FROM folders WHERE path = ? LIMIT 2").bind(path).all<{ id: string }>();
  if (cached.results.length === 1) {
    try {
      const file = await drive.file(cached.results[0].id);
      if (child(file, parent, name) && file.mimeType === folderMime) return file.id;
    } catch (error) {
      if (!(error instanceof DriveError) || error.status !== 404) throw error;
    }
  }
  const existing = await find(drive, parent, name);
  if (!existing && !create) throw conflict();
  const file = existing ?? await drive.createFolder(parent, name);
  if (!child(file, parent, name) || file.mimeType !== folderMime) throw denied();
  await db.prepare("INSERT OR REPLACE INTO folders VALUES (?, ?)").bind(file.id, path).run();
  return file.id;
}

async function current(drive: DriveAccess, budget: Budget, file: DriveFile, docID: string, member: string, kind: Kind, grant: Grant) {
  const size = Number(file.size);
  if (file.mimeType.startsWith("application/vnd.google-apps.") ||
      !Number.isSafeInteger(size) || size <= 0) throw denied();
  budget.reserve(size);
  const bytes = await drive.download(file.id, 0, size, size);
  if (bytes.byteLength !== size) throw conflict();
  const source = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const parsed = frontmatter(source);
  if (!parsed) throw denied();
  const { data } = parsed;
  if (data.doc_id !== docID || data.author_id !== member || data.project !== "agents" || data.kind !== kind) throw denied();
  if (data.tags != null && typeof data.tags !== "string" && !strings(data.tags)) throw denied();
  const tags = Array.isArray(data.tags) ? data.tags.join(",") : typeof data.tags === "string" ? data.tags : "";
  if (typeof data.sensitivity !== "string" || !permitted(grant, normalize(data.sensitivity), tags.split(",").map(tagValue))) {
    throw denied();
  }
  return { ...parsed, source, hash: await sha256(bytes) };
}

export async function save(
  env: Env, actor: string, linkedMember: string | null, grant: Grant, kind: Kind, args: WriteArgs,
  onPath: (path: string) => void,
) {
  if (!grant.capabilities?.includes("write")) throw denied();

  const sensitivity = args.sensitivity ?? "internal";
  const tags: string[] = kind === "report" ? ["report", "daily"] : ["note"];
  for (const raw of args.tags ?? []) {
    const tag = tagValue(raw);
    if (/[,\r\n\0]/.test(raw) || !tag || [...tag].length > 128) throw invalid();
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (!permitted(grant, sensitivity, tags)) {
    const ceiling = grant.sensitivity_ceiling;
    if (levels.indexOf(sensitivity) > levels.indexOf(ceiling)) {
      throw new WriteError("denied", "unauthorized", undefined,
        `この権限で書ける sensitivity は ${ceiling} までです．sensitivity に ${ceiling} を指定してください（省略すると ${sensitivity} になります）．`);
    }
    throw denied();
  }
  const member = args.member_id;
  await checkMember(env, actor, linkedMember, member);

  const changeSummary = trim(args.change_summary ?? "");
  if (args.base_sha256 && !changeSummary) {
    throw new WriteError("invalid", "change_summary_required", undefined, "更新には change_summary が必要です。何をなぜ変えたかを書いてください。");
  }
  checkBody(args.content);

  const key = kind === "report" ? args.date : args.slug;
  if (!key) throw invalid();
  const title = trim(args.title ?? "") || (kind === "report" ? `${member} の日報 ${key}` : key);
  if ([title, ...tags, args.content].some(value => excludedDocument(key + ".md", value))) throw invalid();
  return saveDocument(env, actor, grant, kind, member, key, args.base_sha256, onPath, (before, docID, time) => {
    const header = {
      actor, author: member, author_id: member, created_at: before?.data.created_at ?? time, doc_id: docID, kind, project: "agents",
      provenance: { actor, type: "canonical" }, self_declared: linkedMember === null, sensitivity, tags, title, updated_at: time,
      ...(typeof before?.data.status === "string" && { status: before.data.status }),
      ...(typeof before?.data.superseded_by === "string" && { superseded_by: before.data.superseded_by }),
      ...(changeSummary && { change_summary: changeSummary }),
    };
    return formatDocument(header, args.content);
  }, title);
}

export async function checkMember(env: Env, actor: string, linkedMember: string | null, member: string) {
  const selfDeclared = linkedMember === null;
  if ((!selfDeclared && member !== linkedMember) ||
      (member.startsWith("KTO-") && (selfDeclared || !actor.startsWith("user:")))) {
    throw new WriteError("denied", "member_mismatch");
  }
  const roster = await env.DB.prepare("SELECT value FROM config WHERE key = 'members'").first<string>("value");
  if (roster !== null) {
    const members: unknown = JSON.parse(roster);
    if (!strings(members) || !members.includes(member)) throw new WriteError("denied", "unknown_member");
  }
}

export function checkBody(content: string) {
  const body = trim(content);
  const opening = /^---[\t \r]*\n/.exec(trim(body.replace(/^\uFEFF/, "")));
  const afterOpening = opening?.input.slice(opening[0].length);
  if (!body || encode(content).byteLength > bodyLimit || content.includes("\0") ||
      (afterOpening !== undefined && /(?:^|\n)(---|\.\.\.)[\t \r]*(?=\n|$)/.test(afterOpening))) throw invalid();
}

function snapshotTime(data: Record<string, unknown>) {
  const updated = typeof data.updated_at === "string" ? Date.parse(data.updated_at) : NaN;
  return new Date(Number.isFinite(updated) ? updated : String(data.created_at)).toISOString();
}

export type CurrentDocument = Awaited<ReturnType<typeof current>>;

export async function saveDocument(
  env: Env, actor: string, grant: Grant, kind: Kind, member: string, key: string, base: string | undefined, onPath: (path: string) => void,
  format: (before: CurrentDocument | undefined, docID: string, time: string) => string | Promise<string>,
  title?: string,
) {
  const dir = ["agents", member, kind === "report" ? "reports" : "notes"];
  const name = key + ".md";
  const path = ["content", ...dir, name].join("/");
  const docID = kind === "report" ? `report-${member}-${key}` : `note-${member}:${key}`;
  onPath(path);

  const { DB: db, DRIVE_ROOT_FOLDER_ID: root } = env;
  const budget = new Budget(AbortSignal.timeout(60_000));
  const drive = connectDrive(env, budget);
  const lease = crypto.randomUUID();
  const time = Date.now();
  // Share the writer lease with sync so neither can commit a stale index entry.
  const acquired = await db.prepare(`UPDATE write_lease SET owner = ?, expires_at = ?
    WHERE expires_at <= ? AND (SELECT lease_until FROM sync_state) <= ?`)
    .bind(lease, time + 5 * 60_000, time, time).run();
  if (!acquired.meta.changes) throw busy();
  try {
    const state = await db.prepare("SELECT root_id, generation FROM sync_state").first<{ root_id: string | null; generation: number }>();
    if (!state || (state.root_id !== null && state.root_id !== root)) throw busy();
    let parent = root;
    let folderPath = "content";
    const rootFile = await drive.file(root);
    if (rootFile.trashed || rootFile.mimeType !== folderMime) throw denied();
    for (const part of dir) {
      folderPath += "/" + part;
      parent = await folder(db, drive, folderPath, parent, part, !base);
    }
    const existing = await find(drive, parent, name);
    const time = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
    const before = existing ? await current(drive, budget, existing, docID, member, kind, grant) : undefined;
    if (before?.hash !== base) throw conflict(before?.hash);
    if (before && (typeof before.data.created_at !== "string" || !Number.isFinite(Date.parse(before.data.created_at)))) {
      throw new Error("Invalid creation date");
    }

    const bytes = encode(await format(before, docID, time)).buffer;
    if (bytes.byteLength > maxDownloadBytes) throw invalid();
    const source = decode(bytes);
    const parsed = frontmatter(source);
    if (!parsed || parsed.data.title !== (title ?? before?.data.title) ||
        parsed.data.doc_id !== docID || excludedDocument(name, source)) throw invalid();
    const hash = await sha256(bytes);
    if (existing) {
      const latest = await drive.file(existing.id);
      if (!child(latest, parent, name) || latest.version !== existing.version ||
          latest.md5Checksum !== existing.md5Checksum) throw conflict();
    }
    if (budget.requests < 2) throw new Error("Insufficient Drive request budget for upload and verification");
    const uploaded = existing ? await drive.updateMarkdown(existing.id, bytes) : await drive.createMarkdown(parent, name, bytes);
    if (!uploaded.id || !uploaded.md5Checksum) throw new Error("Incomplete Drive write response");
    const file = await drive.file(uploaded.id, true);
    if (!child(file, parent, name) || file.version !== uploaded.version || file.md5Checksum !== uploaded.md5Checksum ||
        Number(file.size) !== bytes.byteLength || (file.sha256Checksum && file.sha256Checksum !== hash)) throw conflict();
    const writes = await documentWrites(db, file, path, bytes, state.generation, { parsed, hash });
    if (typeof writes === "string") throw new Error(writes);
    const history = historyWrites(db, docID, {
      hash, member, actor, source, time: new Date().toISOString(),
      summary: typeof parsed.data.change_summary === "string" ? parsed.data.change_summary : null,
    }, before && {
      hash: before.hash, member, actor: null, source: before.source,
      time: snapshotTime(before.data),
      summary: "履歴の記録を始める前の版",
    });
    await db.batch([...writes, ...history,
      db.prepare("DELETE FROM docs WHERE path = ? AND drive_file_id <> ?").bind(path, file.id),
      db.prepare("DELETE FROM sync_diagnostics WHERE file_id = ?").bind(file.id),
      db.prepare("UPDATE sync_state SET root_id = ? WHERE root_id IS NULL").bind(root),
    ]);
    return { status: "ok", doc_id: docID, relative_path: path, sha256: hash, action: existing ? "updated" : "created" };
  } catch (error) {
    if (error instanceof DriveError && error.status === 403) {
      throw new WriteError("denied", "drive_write_forbidden", undefined, "サービスアカウントに書き込みの権限がありません");
    }
    throw error;
  } finally {
    await db.prepare("UPDATE write_lease SET owner = NULL, expires_at = 0 WHERE owner = ?").bind(lease).run();
  }
}

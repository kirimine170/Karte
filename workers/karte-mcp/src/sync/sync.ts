import { maxCsvBytes, sharedCsvPath } from "../csv";
import { Budget, DriveError, DriveFailure, folderMime, type DriveAccess, type DriveFile } from "../drive/access";
import { lower, now } from "../shared";
import { errorReason } from "./errors";
import { recordSync, syncReason } from "./health";
import { documentWrites, inboxMessage, inboxPath } from "./document";

export const maxFileBytes = 1_900_000;
const weekly = 7 * 24 * 60 * 60 * 1000;
const filesPerTick = 5;

interface State {
  page_token: string | null;
  scanning: number;
  rebuild: number;
  last_scan_at: string | null;
  generation: number;
  root_id: string | null;
}

interface Pending {
  id: string;
  path: string;
  version: string | null;
  offset: number;
}

interface Folder { folder_id: string; path: string; page_token: string | null }

function eligible(name: string) {
  return name !== "." && name !== ".." && name !== ".trash" && !/[\/\\\0]/.test(name);
}

const markdown = (file: DriveFile) => /\.md$/i.test(file.name) && !file.mimeType.startsWith("application/vnd.google-apps.");

function csvScope(file: DriveFile, path: string) {
  if (!sharedCsvPath(path) || file.mimeType.startsWith("application/vnd.google-apps.")) return;
  const lines = file.description?.split(/\r?\n/).map(line => line.trim()) ?? [];
  if (lines.includes("karte-web: hidden") || lines.includes("karte-web: confidential")) return;
  if (lines.includes("karte-web: internal")) return "internal";
  return lines.includes("karte-web: public") ? "public" : "internal";
}

export async function sync(db: D1Database, drive: DriveAccess | (() => DriveAccess), root: string, budget = new Budget()) {
  const lease = crypto.randomUUID();
  const acquired = await db.prepare("UPDATE sync_state SET lease = ?, lease_until = ? WHERE lease_until <= ? AND (SELECT expires_at FROM write_lease) <= ?")
    .bind(lease, Date.now() + 16 * 60 * 1000, Date.now(), Date.now()).run();
  if (!acquired.meta.changes) return;
  try {
    await new SyncRun(db, typeof drive === "function" ? drive() : drive, root, budget).run();
    await recordSync(db, lease, null, null);
  } catch (error) {
    const message = error instanceof DriveError || error instanceof SyncError || error instanceof DriveSyncError ? error.message :
      `Sync failed: ${errorReason(error)}`.slice(0, 200);
    console.error(message);
    await recordSync(db, lease, message, syncReason(error));
  } finally {
    await db.prepare("UPDATE sync_state SET lease = NULL, lease_until = 0 WHERE lease = ?").bind(lease).run();
  }
}

class SyncError extends Error {}
class DriveSyncError extends DriveFailure {}

function accessLost(error: unknown) {
  return error instanceof DriveError && [403, 404].includes(error.status);
}

class SyncRun {
  constructor(private db: D1Database, private drive: DriveAccess, private root: string, private budget: Budget) {}

  private sql(sql: string, ...args: unknown[]) {
    return this.db.prepare(sql).bind(...args);
  }

  async run() {
    let state = (await this.sql("SELECT * FROM sync_state").first<State>())!;
    if (state.root_id !== this.root) {
      await this.clearRoot();
      state = { ...state, scanning: 0, rebuild: 1, page_token: null };
    }
    if (!state.scanning && (state.rebuild || !state.page_token || !state.last_scan_at ||
        Date.now() - Date.parse(state.last_scan_at) >= weekly)) {
      let token;
      try {
        token = await this.drive.startToken();
      } catch (error) {
        if (accessLost(error)) await this.checkRoot();
        throw error;
      }
      if (!token) throw new DriveSyncError("Missing Drive start page token");
      await this.checkRoot();
      await this.db.batch([
        this.sql("DELETE FROM folders"), this.sql("DELETE FROM scan_queue"), this.sql("DELETE FROM pending_files"),
        this.sql("INSERT INTO folders VALUES (?, 'content')", this.root),
        this.sql("INSERT INTO scan_queue (folder_id, path) VALUES (?, 'content')", this.root),
        this.sql("UPDATE sync_state SET scanning = 1, rebuild = 0, page_token = ?, generation = generation + 1", token),
      ]);
      state = { ...state, scanning: 1, generation: state.generation + 1 };
    }

    if (state.scanning) await this.scanPage();
    else await this.changesPage(state.page_token!);
    await this.ingest(state.generation);

    if (state.scanning && !await this.sql("SELECT 1 FROM scan_queue UNION ALL SELECT 1 FROM pending_files LIMIT 1").first()) {
      await this.db.batch([
        this.sql("DELETE FROM docs WHERE scan_generation <> ?", state.generation),
        this.sql("DELETE FROM csv_files WHERE scan_generation <> ?", state.generation),
        this.sql("DELETE FROM sync_diagnostics WHERE generation <> ?", state.generation),
        this.sql("UPDATE sync_state SET scanning = 0, last_scan_at = ?", now()),
      ]);
    }
  }

  private childPath(parent: string, file: DriveFile) {
    if (file.trashed || !eligible(file.name)) return;
    const path = parent + "/" + file.name;
    if (lower(path) === "content/.decision-log" ||
        (inboxPath(path) && file.mimeType !== folderMime && !inboxMessage(path))) return;
    return path;
  }

  private queue(id: string, path: string) {
    return this.sql("INSERT INTO pending_files (id, path) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET path = excluded.path", id, path);
  }

  private async scanPage() {
    const folder = await this.sql("SELECT folder_id, path, page_token FROM scan_queue ORDER BY seq LIMIT 1").first<Folder>();
    if (!folder) return;
    let page;
    try {
      page = await this.drive.children(folder.folder_id, folder.page_token ?? undefined);
    } catch (error) {
      if (folder.folder_id === this.root && accessLost(error)) {
        await this.clearRoot();
      }
      if (!(error instanceof DriveError) || error.status !== 404 || folder.folder_id === this.root) throw error;
      await this.db.batch([this.sql("DELETE FROM scan_queue WHERE folder_id = ?", folder.folder_id),
        this.sql("DELETE FROM folders WHERE id = ?", folder.folder_id)]);
      return;
    }
    const writes = [];
    for (const file of page.files ?? []) {
      if (file.id === this.root) continue;
      const path = this.childPath(folder.path, file);
      if (!path) continue;
      if (file.mimeType === folderMime) {
        writes.push(this.sql("INSERT OR IGNORE INTO folders VALUES (?, ?)", file.id, path),
          this.sql("INSERT OR IGNORE INTO scan_queue (folder_id, path) VALUES (?, ?)", file.id, path));
      } else if (markdown(file) || csvScope(file, path)) writes.push(this.queue(file.id, path));
    }
    writes.push(page.nextPageToken
      ? this.sql("UPDATE scan_queue SET page_token = ? WHERE folder_id = ?", page.nextPageToken, folder.folder_id)
      : this.sql("DELETE FROM scan_queue WHERE folder_id = ?", folder.folder_id));
    await this.db.batch(writes);
  }

  private async pathFor(file: DriveFile) {
    const folder = await this.sql("SELECT path FROM folders WHERE id IN (SELECT value FROM json_each(?)) ORDER BY path LIMIT 1",
      JSON.stringify(file.parents ?? [])).first<string>("path");
    return folder ? this.childPath(folder, file) : undefined;
  }

  private remove(id: string) {
    return [
      this.sql("DELETE FROM pending_files WHERE id = ?", id),
      this.sql("DELETE FROM docs WHERE drive_file_id = ?", id),
      this.sql("DELETE FROM csv_files WHERE drive_file_id = ?", id),
      this.sql("DELETE FROM sync_diagnostics WHERE file_id = ?", id),
    ];
  }

  private async changesPage(token: string) {
    let page;
    try {
      page = await this.drive.changes(token);
    } catch (error) {
      if (error instanceof DriveError && error.status === 410) {
        await this.sql("UPDATE sync_state SET rebuild = 1").run();
      }
      if (accessLost(error)) await this.checkRoot();
      throw error;
    }
    const next = page.nextPageToken ?? page.newStartPageToken;
    if (!next) throw new DriveSyncError("Missing Drive changes page token");
    // Apply changes before advancing the cursor. Retrying a page is safe.
    for (const { changeType, fileId: id, file, removed } of page.changes ?? []) {
      if (changeType === "drive") {
        if (removed) await this.checkRoot();
        continue;
      }
      if (typeof id !== "string" || !id) continue;
      const path = !removed && file ? await this.pathFor(file) : undefined;
      const before = await this.sql("SELECT path FROM folders WHERE id = ?", id).first<string>("path");
      if (id === this.root) {
        if (removed || file?.trashed) {
          await this.clearRoot();
        }
      } else if (before || file?.mimeType === folderMime) {
        if ((before ?? undefined) === path) continue;
        const writes = [this.sql("UPDATE sync_state SET rebuild = 1")];
        if (before) {
          const prefix = before + "/";
          writes.push(this.sql("DELETE FROM docs WHERE instr(path, ?) = 1", prefix),
            this.sql("DELETE FROM csv_files WHERE instr(path, ?) = 1", prefix),
            this.sql("DELETE FROM pending_files WHERE instr(path, ?) = 1", prefix),
            this.sql("DELETE FROM sync_diagnostics WHERE instr(path, ?) = 1", prefix),
            this.sql("DELETE FROM folders WHERE id = ? OR instr(path, ?) = 1", id, prefix));
        }
        await this.db.batch(writes);
      } else if (path && file && (markdown(file) || csvScope(file, path))) {
        // An inbox edit can change who may read the message.
        await this.db.batch([
          this.sql("DELETE FROM docs WHERE drive_file_id = ? AND (path <> ? OR ?)", id, path, inboxPath(path) ? 1 : 0),
          this.sql("DELETE FROM csv_files WHERE drive_file_id = ?", id),
          this.queue(id, path),
        ]);
      } else await this.db.batch(this.remove(id));
    }
    await this.sql("UPDATE sync_state SET page_token = ?", next).run();
  }

  private async checkRoot() {
    let folder;
    try {
      folder = await this.drive.file(this.root);
    } catch (error) {
      if (accessLost(error)) await this.clearRoot();
      throw error;
    }
    if (folder.trashed || folder.mimeType !== folderMime) {
      await this.clearRoot();
      throw new DriveSyncError("Drive root is not an active folder");
    }
  }

  private async clearRoot() {
    await this.db.batch([
      this.sql("DELETE FROM docs"), this.sql("DELETE FROM csv_files"), this.sql("DELETE FROM folders"), this.sql("DELETE FROM scan_queue"),
      this.sql("DELETE FROM pending_files"), this.sql("DELETE FROM sync_diagnostics"),
      this.sql("UPDATE sync_state SET scanning = 0, rebuild = 1, page_token = NULL, last_scan_at = NULL, root_id = ?", this.root),
    ]);
  }

  private async diagnostic(file: Pending, path: string, generation: number, code: string) {
    await this.db.batch([
      this.sql("DELETE FROM docs WHERE drive_file_id = ?", file.id),
      this.sql("DELETE FROM csv_files WHERE drive_file_id = ?", file.id),
      this.sql("DELETE FROM pending_files WHERE id = ?", file.id),
      this.sql("INSERT OR REPLACE INTO sync_diagnostics VALUES (?, ?, ?, ?)", file.id, path, code, generation),
    ]);
  }

  private async ingest(generation: number) {
    const { results } = await this.sql("SELECT * FROM pending_files ORDER BY seq LIMIT ?", filesPerTick).all<Pending>();
    let failure: unknown;
    for (const pending of results) {
      if (this.budget.bytes <= 0 || this.budget.requests < 4) break;
      try {
        await this.ingestFile(pending, generation);
      } catch (error) {
        if (error instanceof DriveError && [401, 429].includes(error.status)) throw error;
        if (error instanceof DriveError && error.status === 404) {
          await this.db.batch(this.remove(pending.id));
        } else if (error instanceof DriveError && error.status === 403) {
          // A file can be inaccessible even while the folder is visible.
          // Remove the old copy and let the next scan or change retry it.
          await this.diagnostic(pending, pending.path, generation, "drive_file_forbidden");
          failure ??= error;
        } else {
          // Retry behind the other files, retaining any saved download chunks.
          await this.sql("UPDATE pending_files SET seq = (SELECT max(seq) + 1 FROM pending_files) WHERE id = ?", pending.id).run();
          failure ??= error instanceof Error ? error : new SyncError("Document indexing failed");
        }
      }
    }
    if (failure) throw failure;
  }

  private async ingestFile(pending: Pending, generation: number) {
    const file = await this.drive.file(pending.id);
    const path = await this.pathFor(file);
    const sensitivity = path && csvScope(file, path);
    if (!path || (!markdown(file) && !sensitivity)) {
      await this.db.batch(this.remove(pending.id));
      return;
    }
    if (sensitivity) {
      await this.ingestCsv(file, path, generation, sensitivity);
      return;
    }
    const size = Number(file.size);
    if (!Number.isSafeInteger(size) || size < 0) {
      await this.diagnostic(pending, path, generation, "missing_size");
      return;
    }
    if (size > maxFileBytes) {
      await this.diagnostic(pending, path, generation, "document_too_large");
      return;
    }

    const modified = new Date(file.modifiedTime ?? 0);
    if (!Number.isFinite(modified.getTime())) {
      await this.diagnostic(pending, path, generation, "invalid_modified_time");
      return;
    }
    const unchanged = file.md5Checksum && await this.sql(
      "SELECT 1 FROM docs WHERE drive_file_id = ? AND md5 = ? AND path = ?", file.id, file.md5Checksum, path).first();
    if (unchanged) {
      const updated = modified.toISOString().replace(/\.\d{3}Z$/, "Z");
      await this.db.batch([
        this.sql("UPDATE docs SET updated_at = ?, scan_generation = ?, indexed_at = ? WHERE drive_file_id = ?", updated, generation, now(), file.id),
        this.sql("DELETE FROM pending_files WHERE id = ?", file.id),
      ]);
      return;
    }

    const version = JSON.stringify([path, file.version, file.md5Checksum, size, file.modifiedTime]);
    const offset = version === pending.version ? pending.offset : 0;
    if (offset === 0 && pending.offset !== 0) {
      await this.db.batch([
        this.sql("DELETE FROM file_chunks WHERE file_id = ?", file.id),
        this.sql("UPDATE pending_files SET offset = 0, version = NULL WHERE id = ?", file.id),
      ]);
    }
    const length = Math.min(size - offset, this.budget.bytes);
    this.budget.reserve(length);
    const part = length ? await this.drive.download(file.id, offset, length, size) : new ArrayBuffer(0);
    if (part.byteLength !== length) throw new DriveSyncError("Drive download size changed");
    if (offset + length < size) {
      await this.db.batch([
        this.sql("INSERT INTO file_chunks VALUES (?, ?, ?)", file.id, offset, part),
        this.sql("UPDATE pending_files SET offset = ?, version = ? WHERE id = ?", offset + length, version, file.id),
      ]);
      return;
    }

    const after = await this.drive.file(file.id);
    if (file.version !== after.version || file.md5Checksum !== after.md5Checksum || file.modifiedTime !== after.modifiedTime) return;
    let bytes = part;
    if (offset) {
      const { results } = await this.sql("SELECT offset, data FROM file_chunks WHERE file_id = ? ORDER BY offset", file.id)
        .all<{ offset: number; data: number[] }>();
      const joined = new Uint8Array(size);
      let written = 0;
      for (const chunk of results) {
        if (chunk.offset !== written) throw new SyncError("Incomplete saved Drive download");
        joined.set(chunk.data, written);
        written += chunk.data.length;
      }
      if (offset !== written) throw new SyncError("Incomplete saved Drive download");
      joined.set(new Uint8Array(part), offset);
      bytes = joined.buffer;
    }
    const writes = await documentWrites(this.db, file, path, bytes, generation);
    if (typeof writes === "string") {
      await this.diagnostic(pending, path, generation, writes);
      return;
    }
    await this.db.batch([...writes,
      this.sql("DELETE FROM csv_files WHERE drive_file_id = ?", file.id),
      this.sql("DELETE FROM sync_diagnostics WHERE file_id = ?", file.id),
      this.sql("DELETE FROM pending_files WHERE id = ?", file.id),
    ]);
  }

  private async ingestCsv(file: DriveFile, path: string, generation: number, sensitivity: string) {
    const size = Number(file.size);
    if (!Number.isSafeInteger(size) || size < 0) {
      await this.saveCsv(file, path, generation, sensitivity, null, "format");
      return;
    }
    if (size > maxCsvBytes) {
      await this.saveCsv(file, path, generation, sensitivity, null, "size");
      return;
    }
    if (size > this.budget.bytes) return;
    this.budget.reserve(size);
    const bytes = size ? await this.drive.download(file.id, 0, size, size) : new ArrayBuffer(0);
    if (bytes.byteLength !== size) throw new DriveSyncError("Drive download size changed");
    const after = await this.drive.file(file.id);
    if (file.version !== after.version || file.md5Checksum !== after.md5Checksum ||
        file.modifiedTime !== after.modifiedTime || file.size !== after.size ||
        await this.pathFor(after) !== path || csvScope(after, path) !== sensitivity) return;

    let body;
    try {
      body = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      await this.saveCsv(file, path, generation, sensitivity, null, "format");
      return;
    }
    await this.saveCsv(file, path, generation, sensitivity, body, null);
  }

  private async saveCsv(file: DriveFile, path: string, generation: number, sensitivity: string,
    body: string | null, issue: "format" | "size" | null) {
    await this.db.batch([
      this.sql("DELETE FROM docs WHERE drive_file_id = ?", file.id),
      this.sql("INSERT OR REPLACE INTO csv_files VALUES (?, ?, ?, ?, ?, ?)", file.id, path, sensitivity, body, issue, generation),
      this.sql("DELETE FROM sync_diagnostics WHERE file_id = ?", file.id),
      this.sql("DELETE FROM pending_files WHERE id = ?", file.id),
    ]);
  }
}

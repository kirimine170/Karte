import type { Env } from "../shared";
import { Budget, DriveError, DriveFailure, driveJson, folderMime, type ChangesPage, type DriveAccess, type DriveFile, type FilesPage } from "./access";

const endpoint = "https://www.googleapis.com/drive/v3/";
const fields = "id,name,mimeType,parents,description,trashed,md5Checksum,modifiedTime,size,version";
const writeFields = fields + ",sha256Checksum";

export interface AccessToken {
  access_token: string;
  expires_at?: number;
}

export interface TokenSource {
  accessToken(): Promise<AccessToken>;
  clear(accessToken: string): Promise<void>;
}

export class GoogleDrive implements DriveAccess {
  private accessToken?: AccessToken;

  constructor(
    private readonly env: Env,
    private readonly budget: Budget,
    private readonly tokens: TokenSource,
  ) {}

  private async token() {
    const cached = this.accessToken;
    if (cached && (cached.expires_at === undefined || cached.expires_at > Math.floor(Date.now() / 1000) + 60)) {
      return cached;
    }
    return this.accessToken = await this.tokens.accessToken();
  }

  private async get(path: string, params: Record<string, string>, range?: string) {
    return this.request(endpoint, path, params, range ? { headers: { Range: range } } : {});
  }

  private async request(base: string, path: string, params: Record<string, string>, init: RequestInit) {
    const query = new URLSearchParams({ supportsAllDrives: "true", ...params });
    const headers = new Headers(init.headers);
    const accessToken = await this.token();
    headers.set("Authorization", "Bearer " + accessToken.access_token);
    const response = await this.budget.fetch(base + path + "?" + query, { ...init, headers });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) {
        if (this.accessToken === accessToken) this.accessToken = undefined;
        await this.tokens.clear(accessToken.access_token);
      }
      throw new DriveError(response.status);
    }
    return response;
  }

  async startToken() {
    const params: Record<string, string> = this.env.DRIVE_KIND === "my-drive" ? {} : { driveId: this.env.DRIVE_ID };
    const body = await driveJson<{ startPageToken: string }>(await this.get("changes/startPageToken", params));
    return body.startPageToken;
  }

  async changes(pageToken: string) {
    const scope: Record<string, string> = this.env.DRIVE_KIND === "my-drive" ?
      { includeItemsFromAllDrives: "false", spaces: "drive" } :
      { driveId: this.env.DRIVE_ID, includeItemsFromAllDrives: "true" };
    return driveJson<ChangesPage>(await this.get("changes", {
      ...scope, pageToken, pageSize: "5",
      fields: `nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file(${fields}))`,
    }));
  }

  children(id: string, token?: string) {
    return this.list(id, token);
  }

  namedChildren(id: string, name: string, token?: string) {
    return this.list(id, token, name);
  }

  private async list(id: string, token?: string, name?: string) {
    const parent = id.replace(/[\\']/g, "\\$&");
    const scope: Record<string, string> = this.env.DRIVE_KIND === "my-drive" ?
      { includeItemsFromAllDrives: "false", corpora: "user", spaces: "drive" } :
      { driveId: this.env.DRIVE_ID, includeItemsFromAllDrives: "true", corpora: "drive" };
    return driveJson<FilesPage>(await this.get("files", {
      ...scope,
      q: `'${parent}' in parents and trashed = false` +
        (name === undefined ? "" : ` and name = '${name.replace(/[\\']/g, "\\$&")}'`), pageSize: "30",
      fields: `nextPageToken,files(${fields})`,
      ...(token ? { pageToken: token } : {}),
    }));
  }

  async createFolder(parent: string, name: string) {
    return (await this.request(endpoint, "files", { fields }, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, parents: [parent], mimeType: folderMime }),
    })).json<DriveFile>();
  }

  async createMarkdown(parent: string, name: string, source: ArrayBuffer) {
    const boundary = crypto.randomUUID();
    const meta = JSON.stringify({ name, parents: [parent], mimeType: "text/markdown" });
    const body = new Blob([
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n`,
      `--${boundary}\r\nContent-Type: text/markdown\r\n\r\n`, source, `\r\n--${boundary}--\r\n`,
    ]);
    return this.upload("files", "multipart", {
      method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body,
    });
  }

  updateMarkdown(id: string, source: ArrayBuffer) {
    return this.upload("files/" + encodeURIComponent(id), "media", {
      method: "PATCH", headers: { "Content-Type": "text/markdown" }, body: source,
    });
  }

  private async upload(path: string, uploadType: string, init: RequestInit) {
    return (await this.request("https://www.googleapis.com/upload/drive/v3/", path, { uploadType, fields: writeFields }, init))
      .json<DriveFile>();
  }

  async file(id: string, checksum = false) {
    return driveJson<DriveFile>(await this.get("files/" + encodeURIComponent(id), { fields: checksum ? writeFields : fields }));
  }

  async download(id: string, offset: number, length: number, size: number) {
    const end = offset + length - 1;
    const response = await this.get("files/" + encodeURIComponent(id), { alt: "media" },
      length === size ? undefined : `bytes=${offset}-${end}`);
    const reader = response.body?.getReader();
    if (!reader) throw new DriveFailure("Drive response body missing");
    try {
      if (length !== size && (response.status !== 206 ||
          response.headers.get("Content-Range") !== `bytes ${offset}-${end}/${size}`)) {
        throw new DriveFailure("Drive response range mismatch");
      }
      const result = new Uint8Array(length);
      let written = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (written + value.length > length) throw new DriveFailure("Drive response exceeds requested size");
        result.set(value, written);
        written += value.length;
      }
      if (written !== length) throw new DriveFailure("Incomplete Drive response");
      return result.buffer;
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }
}

import { encode, type Env } from "../shared";
import { Budget, DriveError, folderMime, type ChangesPage, type DriveAccess, type DriveFile, type FilesPage } from "./access";

const endpoint = "https://www.googleapis.com/drive/v3/";
const tokenURL = "https://oauth2.googleapis.com/token";
const fields = "id,name,mimeType,parents,trashed,md5Checksum,modifiedTime,size,version";
const writeFields = fields + ",sha256Checksum";

interface Account {
  client_email: string;
  private_key: string;
}

function base64url(value: Uint8Array) {
  return btoa(String.fromCharCode(...value)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function assertion(account: Account, issued: number) {
  const packed = (value: object) => base64url(encode(JSON.stringify(value)));
  const claims = packed({
    iss: account.client_email,
    scope: "https://www.googleapis.com/auth/drive",
    aud: tokenURL,
    iat: issued,
    exp: issued + 3600,
  });
  const data = packed({ alg: "RS256", typ: "JWT" }) + "." + claims;
  const pem = account.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const bytes = Uint8Array.from(atob(pem), char => char.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", bytes, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, encode(data));
  return data + "." + base64url(new Uint8Array(signature));
}

export class ServiceAccountDrive implements DriveAccess {
  private accessToken?: string;

  constructor(private readonly env: Env, private readonly budget: Budget) {}

  private async token() {
    if (this.accessToken) return this.accessToken;
    const issued = Math.floor(Date.now() / 1000);
    const cached = await this.env.DB.prepare("SELECT access_token FROM drive_token WHERE expires_at > ?")
      .bind(issued + 60).first<string>("access_token");
    if (cached) return this.accessToken = cached;
    let jwt: string;
    try {
      jwt = await assertion(JSON.parse(this.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? ""), issued);
    } catch {
      throw new Error("Invalid Google service account secret");
    }
    const response = await this.budget.fetch(tokenURL, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (!response.ok) throw new Error(`Google token endpoint returned HTTP ${response.status}`);
    const token = await response.json<{ access_token: string; expires_in: number }>();
    if (typeof token.access_token !== "string" || !token.access_token || !Number.isFinite(token.expires_in)) {
      throw new Error("Invalid Google token response");
    }
    await this.env.DB.prepare("INSERT OR REPLACE INTO drive_token VALUES (1, ?, ?)")
      .bind(token.access_token, issued + token.expires_in).run();
    return this.accessToken = token.access_token;
  }

  private async get(path: string, params: Record<string, string>, range?: string) {
    return this.request(endpoint, path, params, range ? { headers: { Range: range } } : {});
  }

  private async request(base: string, path: string, params: Record<string, string>, init: RequestInit) {
    const query = new URLSearchParams({ supportsAllDrives: "true", ...params });
    const headers = new Headers(init.headers);
    headers.set("Authorization", "Bearer " + await this.token());
    const response = await this.budget.fetch(base + path + "?" + query, { ...init, headers });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) {
        this.accessToken = undefined;
        await this.env.DB.prepare("DELETE FROM drive_token").run();
      }
      throw new DriveError(response.status);
    }
    return response;
  }

  async startToken() {
    const body = await (await this.get("changes/startPageToken", { driveId: this.env.DRIVE_ID }))
      .json<{ startPageToken: string }>();
    return body.startPageToken;
  }

  async changes(pageToken: string) {
    // Each change can use three D1 calls. Leave room for ingest and lease updates.
    return (await this.get("changes", {
      driveId: this.env.DRIVE_ID, includeItemsFromAllDrives: "true", pageToken, pageSize: "5",
      fields: `nextPageToken,newStartPageToken,changes(changeType,fileId,removed,file(${fields}))`,
    })).json<ChangesPage>();
  }

  children(id: string, token?: string) {
    return this.list(id, token);
  }

  namedChildren(id: string, name: string, token?: string) {
    return this.list(id, token, name);
  }

  private async list(id: string, token?: string, name?: string) {
    const parent = id.replace(/[\\']/g, "\\$&");
    return (await this.get("files", {
      driveId: this.env.DRIVE_ID, includeItemsFromAllDrives: "true", corpora: "drive",
      q: `'${parent}' in parents and trashed = false` +
        (name === undefined ? "" : ` and name = '${name.replace(/[\\']/g, "\\$&")}'`), pageSize: "30",
      fields: `nextPageToken,files(${fields})`,
      ...(token ? { pageToken: token } : {}),
    })).json<FilesPage>();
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
    return (await this.get("files/" + encodeURIComponent(id), { fields: checksum ? writeFields : fields })).json<DriveFile>();
  }

  async download(id: string, offset: number, length: number, size: number) {
    const end = offset + length - 1;
    const response = await this.get("files/" + encodeURIComponent(id), { alt: "media" },
      length === size ? undefined : `bytes=${offset}-${end}`);
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Drive response body missing");
    try {
      if (length !== size && (response.status !== 206 ||
          response.headers.get("Content-Range") !== `bytes ${offset}-${end}/${size}`)) {
        throw new Error("Drive response range mismatch");
      }
      const result = new Uint8Array(length);
      let written = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        if (written + value.length > length) throw new Error("Drive response exceeds requested size");
        result.set(value, written);
        written += value.length;
      }
      if (written !== length) throw new Error("Incomplete Drive response");
      return result.buffer;
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
  }
}

import { encode, type Env } from "../shared";
import { Budget, DriveError, type ChangesPage, type DriveAccess, type DriveFile, type FilesPage } from "./access";

const endpoint = "https://www.googleapis.com/drive/v3/";
const tokenURL = "https://oauth2.googleapis.com/token";
const fields = "id,name,mimeType,parents,trashed,md5Checksum,modifiedTime,size,version";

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
    scope: "https://www.googleapis.com/auth/drive.readonly",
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
    const cached = await this.env.DB.prepare("SELECT access_token FROM google_token WHERE expires_at > ?")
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
    await this.env.DB.prepare("INSERT OR REPLACE INTO google_token VALUES (1, ?, ?)")
      .bind(token.access_token, issued + token.expires_in).run();
    return this.accessToken = token.access_token;
  }

  private async get(path: string, params: Record<string, string>, range?: string) {
    const query = new URLSearchParams({ supportsAllDrives: "true", ...params });
    const headers = new Headers({ Authorization: "Bearer " + await this.token() });
    if (range) headers.set("Range", range);
    const response = await this.budget.fetch(endpoint + path + "?" + query, { headers });
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) {
        this.accessToken = undefined;
        await this.env.DB.prepare("DELETE FROM google_token").run();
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
    return (await this.get("changes", {
      driveId: this.env.DRIVE_ID, includeItemsFromAllDrives: "true", pageToken, pageSize: "20",
      fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${fields}))`,
    })).json<ChangesPage>();
  }

  async children(id: string, token?: string) {
    const parent = id.replace(/[\\']/g, "\\$&");
    return (await this.get("files", {
      driveId: this.env.DRIVE_ID, includeItemsFromAllDrives: "true", corpora: "drive",
      q: `'${parent}' in parents and trashed = false`, pageSize: "30",
      fields: `nextPageToken,files(${fields})`,
      ...(token ? { pageToken: token } : {}),
    })).json<FilesPage>();
  }

  async file(id: string) {
    return (await this.get("files/" + encodeURIComponent(id), { fields })).json<DriveFile>();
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

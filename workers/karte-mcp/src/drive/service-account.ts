import { encode, type Env } from "../shared";
import { Budget, DriveFailure, DriveRelogin, driveJson } from "./access";
import { GoogleDrive, type TokenSource } from "./google-drive";

const tokenURL = "https://oauth2.googleapis.com/token";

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

class ServiceAccountTokens implements TokenSource {
  constructor(private readonly env: Env, private readonly budget: Budget) {}

  async accessToken() {
    const issued = Math.floor(Date.now() / 1000);
    const cached = await this.env.DB.prepare("SELECT access_token FROM drive_token WHERE expires_at > ?")
      .bind(issued + 60).first<string>("access_token");
    if (cached) return { access_token: cached };
    let jwt: string;
    try {
      jwt = await assertion(JSON.parse(this.env.GOOGLE_SERVICE_ACCOUNT_JSON ?? ""), issued);
    } catch {
      throw new DriveRelogin("Invalid Google service account secret");
    }
    const response = await this.budget.fetch(tokenURL, {
      method: "POST",
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: jwt }),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (!response.ok) throw new DriveFailure(`Google token endpoint returned HTTP ${response.status}`);
    const token = await driveJson<{ access_token: string; expires_in: number }>(response);
    if (typeof token.access_token !== "string" || !token.access_token || !Number.isFinite(token.expires_in)) {
      throw new DriveFailure("Invalid Google token response");
    }
    await this.env.DB.prepare("INSERT OR REPLACE INTO drive_token VALUES (1, ?, ?)")
      .bind(token.access_token, issued + token.expires_in).run();
    return { access_token: token.access_token };
  }

  async clear() {
    await this.env.DB.prepare("DELETE FROM drive_token").run();
  }
}

export class ServiceAccountDrive extends GoogleDrive {
  constructor(env: Env, budget: Budget) {
    super(env, budget, new ServiceAccountTokens(env, budget));
  }
}

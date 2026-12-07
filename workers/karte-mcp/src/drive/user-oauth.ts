import type { Env } from "../shared";
import { Budget, DriveFailure, DriveRelogin, driveJson } from "./access";
import { GoogleDrive, type AccessToken, type TokenSource } from "./google-drive";

const tokenURL = "https://oauth2.googleapis.com/token";

export const userOAuthErrors = {
  invalid_grant: "更新トークンが失効したか取り消された",
  invalid_client: "クライアント ID か秘密が違う",
  unauthorized_client: "このクライアントには更新トークンを使う許可がない",
};

export const missingSettings = "Drive のクライアント ID と秘密（GOOGLE_DRIVE_OAUTH_CLIENT_* または GOOGLE_OAUTH_CLIENT_*），GOOGLE_DRIVE_REFRESH_TOKEN が必要です";

class UserRefreshTokens implements TokenSource {
  private cacheKey?: string;

  constructor(private readonly env: Env, private readonly budget: Budget) {}

  async accessToken() {
    const refresh = this.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "";
    const allowLoginClient = this.env.BETA_HOST === undefined;
    const clientId = this.env.GOOGLE_DRIVE_OAUTH_CLIENT_ID?.trim() ||
      (allowLoginClient ? this.env.GOOGLE_OAUTH_CLIENT_ID?.trim() : undefined);
    const clientSecret = this.env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET?.trim() ||
      (allowLoginClient ? this.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() : undefined);
    if (!refresh || !clientId || !clientSecret) throw new DriveRelogin(missingSettings);

    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([clientId, refresh])));
    const key = this.cacheKey = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const cached = await this.env.DB.prepare("SELECT access_token, expires_at FROM drive_user_token WHERE key = ? AND expires_at > ?")
      .bind(key, Math.floor(Date.now() / 1000) + 60).first<AccessToken>();
    if (cached) return cached;

    const issuedAt = Math.floor(Date.now() / 1000);
    const response = await this.budget.fetch(tokenURL, {
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refresh,
        client_id: clientId,
        client_secret: clientSecret,
      }),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    if (!response.ok) {
      const body = await response.json<{ error?: unknown }>().catch(() => null);
      const code = body?.error;
      if (typeof code === "string" && Object.hasOwn(userOAuthErrors, code)) {
        throw new DriveRelogin(userOAuthErrors[code as keyof typeof userOAuthErrors]);
      }
      throw new DriveFailure(`Google token endpoint returned HTTP ${response.status}`);
    }
    const token = await driveJson<{ access_token: string; expires_in: number }>(response);
    if (typeof token?.access_token !== "string" || !token.access_token ||
        !Number.isSafeInteger(token.expires_in) || token.expires_in <= 0) {
      throw new DriveFailure("Invalid Google token response");
    }
    const expiresAt = issuedAt + token.expires_in;
    await this.env.DB.prepare("INSERT OR REPLACE INTO drive_user_token (key, access_token, expires_at) VALUES (?, ?, ?)")
      .bind(key, token.access_token, expiresAt).run();
    return { access_token: token.access_token, expires_at: expiresAt };
  }

  async clear(accessToken: string) {
    await this.env.DB.prepare("DELETE FROM drive_user_token WHERE key = ? AND access_token = ?")
      .bind(this.cacheKey, accessToken).run();
  }
}

export class UserOAuthDrive extends GoogleDrive {
  constructor(env: Env, budget: Budget) {
    super(env, budget, new UserRefreshTokens(env, budget));
  }
}

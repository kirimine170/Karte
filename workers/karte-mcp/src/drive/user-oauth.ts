import type { Env } from "../shared";
import { Budget } from "./access";
import { GoogleDrive, type TokenSource } from "./google-drive";

const tokenURL = "https://oauth2.googleapis.com/token";

class UserRefreshTokens implements TokenSource {
  constructor(private readonly env: Env, private readonly budget: Budget) {}

  async accessToken() {
    const refresh = this.env.GOOGLE_DRIVE_REFRESH_TOKEN?.trim() ?? "";
    const clientId = this.env.GOOGLE_OAUTH_CLIENT_ID?.trim() ?? "";
    const clientSecret = this.env.GOOGLE_OAUTH_CLIENT_SECRET?.trim() ?? "";
    if (!refresh || !clientId || !clientSecret) {
      throw new Error("user_oauth requires GOOGLE_OAUTH_CLIENT_ID, GOOGLE_OAUTH_CLIENT_SECRET, and GOOGLE_DRIVE_REFRESH_TOKEN");
    }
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
    if (!response.ok) throw new Error(`Google token endpoint returned HTTP ${response.status}`);
    const token = await response.json<{ access_token: string }>();
    if (typeof token.access_token !== "string" || !token.access_token) {
      throw new Error("Invalid Google token response");
    }
    return token.access_token;
  }

  async clear() {}
}

export class UserOAuthDrive extends GoogleDrive {
  constructor(env: Env, budget: Budget) {
    super(env, budget, new UserRefreshTokens(env, budget));
  }
}

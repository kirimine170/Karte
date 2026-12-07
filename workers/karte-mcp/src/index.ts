import { Budget } from "./drive/access";
import { connectDrive } from "./drive/connect";
import { mcp } from "./mcp";
import { oauth, oauthCallback } from "./oauth";
import type { Env } from "./shared";
import { errorReason } from "./sync/errors";
import { sync } from "./sync/sync";
import { web } from "./web";

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (env.BETA_HOST !== undefined && url.origin !== `https://${env.BETA_HOST}`) {
      return new Response(null, { status: 404 });
    }
    const response = await oauth(request, env, url);
    if (response) return response;
    if (url.pathname === "/auth/callback") {
      const callback = await oauthCallback(request, env, url);
      if (callback) return callback;
    }
    if (url.pathname === "/" || ["/doc/", "/auth/", "/assets/"].some(prefix => url.pathname.startsWith(prefix))) {
      return web(request, env, url);
    }
    return mcp(request, env);
  },
  async scheduled(_event, env) {
    const budget = new Budget();
    try {
      await sync(env.DB, connectDrive(env, budget), env.DRIVE_ROOT_FOLDER_ID, budget);
    } catch (error) {
      console.error(`Could not access sync state: ${errorReason(error)}`.slice(0, 200));
    }
  },
} satisfies ExportedHandler<Env>;

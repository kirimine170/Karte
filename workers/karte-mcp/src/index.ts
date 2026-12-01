import { Budget } from "./drive/access";
import { ServiceAccountDrive } from "./drive/service-account";
import { mcp } from "./mcp";
import type { Env } from "./shared";
import { errorReason } from "./sync/errors";
import { sync } from "./sync/sync";
import { web } from "./web";

export default {
  fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (url.pathname === "/" || ["/doc/", "/auth/", "/assets/"].some(prefix => url.pathname.startsWith(prefix))) {
      return web(request, env, url);
    }
    return mcp(request, env);
  },
  async scheduled(_event, env) {
    const budget = new Budget();
    try {
      await sync(env.DB, new ServiceAccountDrive(env, budget), env.DRIVE_ROOT_FOLDER_ID, budget);
    } catch (error) {
      console.error(`Could not access sync state: ${errorReason(error)}`.slice(0, 200));
    }
  },
} satisfies ExportedHandler<Env>;

import { Budget } from "./drive/access";
import { ServiceAccountDrive } from "./drive/service-account";
import { mcp } from "./mcp";
import type { Env } from "./shared";
import { sync } from "./sync/sync";

export default {
  fetch: mcp,
  async scheduled(_event, env) {
    const budget = new Budget();
    try {
      await sync(env.DB, new ServiceAccountDrive(env, budget), env.DRIVE_ROOT_FOLDER_ID, budget);
    } catch {
      console.error("Could not access sync state");
    }
  },
} satisfies ExportedHandler<Env>;

import { adminArgs, execute, quote, validAgent } from "./admin.mjs";

const usage = "Usage: node scripts/revoke-token.mjs <agent> [--apply] [--config <path>]";
const { positionals: [agent, ...extra], values } = adminArgs(usage);
if (!validAgent(agent) || extra.length) {
  console.error(usage);
  process.exit(1);
}
execute(`UPDATE agent_tokens SET revoked_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE agent = ${quote(agent)} AND revoked_at IS NULL;`, values);

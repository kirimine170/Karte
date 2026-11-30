import { createHash, randomBytes } from "node:crypto";
import { execute, quote, validAgent } from "./admin.mjs";

const usage = "Usage: node scripts/issue-token.mjs <agent> [--apply]";
const [, , agent, option, ...extra] = process.argv;
if (!validAgent(agent) || extra.length) {
  console.error(usage);
  process.exit(1);
}
const secret = randomBytes(32);
const hash = createHash("sha256").update(secret).digest("hex");
const sql = `INSERT INTO agent_tokens VALUES (${quote(agent)}, ${quote(hash)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'), NULL)
ON CONFLICT(agent) DO UPDATE SET sha256 = excluded.sha256, created_at = excluded.created_at, revoked_at = NULL;`;
if (execute(sql, option, usage)) console.log(agent + "." + secret.toString("base64url"));

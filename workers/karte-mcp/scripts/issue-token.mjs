import { createHash, randomBytes } from "node:crypto";
import { parseArgs } from "node:util";
import { execute, quote, validAgent } from "./admin.mjs";
import { geminiMemberPattern } from "../src/policy-schema.mjs";

const usage = "Usage: node scripts/issue-token.mjs <agent> [--member KT-0004] [--apply]";
let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    options: { member: { type: "string" }, apply: { type: "boolean" } },
  });
} catch {
  console.error(usage);
  process.exit(1);
}
const { positionals: [agent, ...extra], values: { member, apply } } = parsed;
if (!validAgent(agent) || extra.length || (agent?.startsWith("agent:gemini:") && !geminiMemberPattern.test(member ?? "")) || (member !== undefined &&
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$(?![\s\S])/.test(member))) {
  console.error(usage);
  process.exit(1);
}
const secret = randomBytes(32);
const hash = createHash("sha256").update(secret).digest("hex");
const sql = `INSERT INTO agent_tokens (agent, sha256, created_at, revoked_at, member_id)
VALUES (${quote(agent)}, ${quote(hash)}, strftime('%Y-%m-%dT%H:%M:%fZ','now'), NULL, ${member ? quote(member) : "NULL"})
ON CONFLICT(agent) DO UPDATE SET sha256 = excluded.sha256, created_at = excluded.created_at,
revoked_at = NULL, member_id = excluded.member_id;`;
if (execute(sql, apply ? "--apply" : undefined, usage)) console.log(agent + "." + secret.toString("base64url"));

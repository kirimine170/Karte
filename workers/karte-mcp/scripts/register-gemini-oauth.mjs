import { createHash, randomBytes } from "node:crypto";
import { writeFileSync } from "node:fs";
import { adminArgs, execute, quote } from "./admin.mjs";
import { geminiMemberPattern, geminiRedirectPattern } from "../src/policy-schema.mjs";

const usage = "Usage: node scripts/register-gemini-oauth.mjs <Google email> <KTG-0001> <redirect URL> <credentials output path> --apply [--config <path>]";
const { positionals: [email, member, redirect, output, ...extra], values } = adminArgs(usage);
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+(?![\s\S])/.test(email ?? "") || !geminiMemberPattern.test(member ?? "") ||
    !geminiRedirectPattern.test(redirect ?? "") || !output || !values.apply || extra.length) {
  console.error(usage);
  process.exit(1);
}

const client_id = randomBytes(32).toString("base64url");
const client_secret = randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(client_secret).digest("hex");
writeFileSync(output, JSON.stringify({ client_id, client_secret }, null, 2) + "\n", { mode: 0o600, flag: "wx" });

const linked = quote(member);
if (execute(`INSERT INTO oauth_clients (client_id, redirect_uris, gemini_email, gemini_member_id, client_secret_sha256)
VALUES (${quote(client_id)}, ${quote(JSON.stringify([redirect]))}, ${quote(email.toLowerCase())}, ${linked}, ${quote(hash)});
INSERT INTO config (key, value) VALUES ('members', json_array(${linked}))
ON CONFLICT(key) DO UPDATE SET value = json_insert(config.value, '$[#]', ${linked})
WHERE NOT EXISTS (SELECT 1 FROM json_each(config.value) WHERE value = ${linked});`, values)) {
  console.log(`Credentials saved to ${output}`);
} else {
  console.error(`Registration failed. Check the remote client before reusing or removing the credentials at ${output}.`);
}

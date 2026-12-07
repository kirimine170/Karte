import { readFileSync } from "node:fs";
import { adminArgs, execute, quote, validAgent } from "./admin.mjs";
import { validGrant } from "../src/policy-schema.mjs";

const usage = "Usage: node scripts/put-actor-policy.mjs <agent> <grant.json> [--apply] [--config <path>]";
const { positionals: [agent, path, ...extra], values } = adminArgs(usage);
if ((!validAgent(agent) && !/^agent:gemini:ktg-[0-9]{4}(?![\s\S])/.test(agent ?? "")) ||
    !path || extra.length) {
  console.error(usage);
  process.exit(1);
}

let grant;
try {
  grant = JSON.parse(readFileSync(path, "utf8"));
  if (!validGrant(grant)) throw new Error("Invalid actor grant");
} catch {
  console.error("Invalid actor grant file");
  process.exit(1);
}

const json = quote(JSON.stringify(grant));
const actor = quote(agent);
const key = quote('$.actors."' + agent + '"');
execute(`INSERT INTO config VALUES ('policy', json_object('protocol_version', '1.0', 'actors', json_object(${actor}, json(${json}))))
ON CONFLICT(key) DO UPDATE SET value = json_set(config.value, ${key}, json(${json}))
WHERE json_extract(config.value, '$.protocol_version') = '1.0' AND json_type(config.value, '$.actors') = 'object';`, values);

import { parseArgs } from "node:util";
import { execute, quote } from "./admin.mjs";
import { memberPattern } from "../src/policy-schema.mjs";

const usage = "Usage: node scripts/put-members.mjs <ID ...> [--apply]";
const memberID = new RegExp(memberPattern + "(?![\\s\\S])");
let parsed;
try {
  parsed = parseArgs({ allowPositionals: true, options: { apply: { type: "boolean" } } });
  if (!parsed.positionals.length || parsed.positionals.some(id => !memberID.test(id))) {
    throw new Error();
  }
} catch {
  console.error(usage);
  process.exit(1);
}

const members = [...new Set(parsed.positionals)];
execute(`INSERT INTO config VALUES ('members', ${quote(JSON.stringify(members))}) ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
  parsed.values.apply ? "--apply" : undefined, usage);

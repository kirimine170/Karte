import { adminArgs, execute, quote } from "./admin.mjs";
import { memberPattern } from "../src/policy-schema.mjs";

const usage = "Usage: node scripts/put-members.mjs <ID ...> [--apply] [--config <path>]";
const memberID = new RegExp(memberPattern + "(?![\\s\\S])");
const { positionals, values } = adminArgs(usage);
if (!positionals.length || positionals.some(id => !memberID.test(id))) {
  console.error(usage);
  process.exit(1);
}

const members = [...new Set(positionals)];
execute(`INSERT INTO config VALUES ('members', ${quote(JSON.stringify(members))}) ON CONFLICT(key) DO UPDATE SET value = excluded.value;`,
  values);

import { readFileSync } from "node:fs";
import { execute, quote } from "./admin.mjs";

const usage = "Usage: node scripts/put-policy.mjs <policy.json> [--apply]";
const [, , path, option, ...extra] = process.argv;
if (!path || extra.length) {
  console.error(usage);
  process.exit(1);
}
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
let policy;
try {
  policy = JSON.parse(readFileSync(path, "utf8"));
  if (!object(policy) || policy.protocol_version !== "1.0" || !object(policy.actors) ||
      Object.values(policy.actors).some(grant => !object(grant) ||
        !["public", "internal", "confidential", "restricted"].includes(grant.sensitivity_ceiling) ||
        !Array.isArray(grant.projects) || !grant.projects.length || grant.projects.some(project => typeof project !== "string"))) {
    throw new Error();
  }
} catch {
  console.error("Invalid policy file");
  process.exit(1);
}
execute(`INSERT INTO config VALUES ('policy', ${quote(JSON.stringify(policy))}) ON CONFLICT(key) DO UPDATE SET value = excluded.value;`, option, usage);

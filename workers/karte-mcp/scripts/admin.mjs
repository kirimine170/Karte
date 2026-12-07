import { parseArgs } from "node:util";
import { spawnSync } from "node:child_process";
import { agentPattern } from "../src/policy-schema.mjs";

export const validAgent = value => agentPattern.test(value ?? "");
export const quote = value => "'" + value.replaceAll("'", "''") + "'";

export function adminArgs(usage, options = {}) {
  try {
    const parsed = parseArgs({
      allowPositionals: true,
      options: { apply: { type: "boolean" }, config: { type: "string" }, ...options },
    });
    if (parsed.values.config !== undefined && !parsed.values.config.trim()) throw new Error();
    return parsed;
  } catch {
    console.error(usage);
    process.exit(1);
  }
}

export function execute(sql, { apply, config }) {
  if (!apply) {
    console.log(sql);
    return true;
  }
  const args = ["wrangler", "d1", "execute", "DB", "--remote", "--command", sql];
  if (config !== undefined) args.push("--config", config);
  const result = spawnSync("npx", args, { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
  return process.exitCode === 0;
}

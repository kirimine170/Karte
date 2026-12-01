import { spawnSync } from "node:child_process";

export const validAgent = value => /^agent:(?:grok|muse|chatgpt)(?::[a-z0-9][a-z0-9_]{0,31})?$/.test(value ?? "");
export const quote = value => "'" + value.replaceAll("'", "''") + "'";

export function execute(sql, option, usage) {
  if (option === undefined) {
    console.log(sql);
    return true;
  }
  if (option !== "--apply") {
    console.error(usage);
    process.exitCode = 1;
    return false;
  }
  const result = spawnSync("npx", ["wrangler", "d1", "execute", "DB", "--remote", "--command", sql], { stdio: "inherit" });
  process.exitCode = result.status ?? 1;
  return process.exitCode === 0;
}

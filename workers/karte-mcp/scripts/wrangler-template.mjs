import { readFileSync } from "node:fs";

export function readWranglerTemplate() {
  const template = readFileSync("wrangler.jsonc", "utf8");
  // Preserve comment markers in quoted strings, including URLs.
  const json = template.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (_, quoted) => quoted ?? " ");
  return JSON.parse(json);
}

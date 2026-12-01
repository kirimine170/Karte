import { readFileSync, writeFileSync } from "node:fs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const driveId = /^[A-Za-z0-9_-]+$/;
const settings = [
  ["REPLACE_WITH_DOCS_ID", "KARTE_DOCS_D1_ID", uuid],
  ["REPLACE_WITH_AUDIT_ID", "KARTE_AUDIT_D1_ID", uuid],
  ["REPLACE_WITH_DRIVE_ID", "KARTE_DRIVE_ID", driveId],
  ["REPLACE_WITH_M1_TEST_FOLDER_ID", "KARTE_DRIVE_ROOT_FOLDER_ID", driveId],
];

function generateConfig() {
  const template = readFileSync("wrangler.jsonc", "utf8");
  // Skip comments while preserving quoted strings, including URLs.
  const json = template.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\r\n]*|\/\*[\s\S]*?\*\//g, (_, quoted) => quoted ?? " ");
  let config = JSON.stringify(JSON.parse(json), null, 2);

  for (const [placeholder, name, pattern] of settings) {
    const value = process.env[name];
    if (!value || value !== value.trim() || !pattern.test(value)) {
      throw new Error(`Missing or invalid ${name}`);
    }

    const marker = JSON.stringify(placeholder);
    if (!config.includes(marker)) {
      throw new Error(`Missing placeholder for ${name} in wrangler.jsonc`);
    }
    config = config.replaceAll(marker, JSON.stringify(value));
  }

  if (config.includes("REPLACE_WITH_")) {
    throw new Error("Unreplaced placeholder in Wrangler config");
  }
  writeFileSync("wrangler.ci.jsonc", config + "\n");
}

try {
  generateConfig();
} catch (error) {
  // A JSON parse error can include input text.
  console.error(error instanceof SyntaxError ? "Invalid JSONC in wrangler.jsonc" : error.message);
  process.exitCode = 1;
}

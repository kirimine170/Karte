import { readFileSync, writeFileSync } from "node:fs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hostname = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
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
  const domain = process.env.KARTE_CUSTOM_DOMAIN;
  if (domain) {
    if (domain !== domain.trim() || !hostname.test(domain)) {
      throw new Error("Invalid KARTE_CUSTOM_DOMAIN");
    }
    const generated = JSON.parse(config);
    generated.routes = [{ pattern: domain, custom_domain: true }];
    config = JSON.stringify(generated, null, 2);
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

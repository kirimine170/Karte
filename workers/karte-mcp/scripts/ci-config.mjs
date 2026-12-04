import { readFileSync, writeFileSync } from "node:fs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hostname = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const emailName = /^[a-z0-9!#$%&'*+/=?^`{|}~_-]+(?:\.[a-z0-9!#$%&'*+/=?^`{|}~_-]+)*$/i;
const validHostname = value => value.length <= 253 && hostname.test(value) &&
  value.split(".").every(label => label.length <= 63);
const validEmail = value => {
  const parts = value.split("@");
  return value.length <= 254 && parts.length === 2 && parts[0].length <= 64 &&
    emailName.test(parts[0]) && validHostname(parts[1]);
};
const driveId = /^[A-Za-z0-9_-]+$/;
const settings = [
  ["REPLACE_WITH_DOCS_ID", "KARTE_DOCS_D1_ID", uuid],
  ["REPLACE_WITH_AUDIT_ID", "KARTE_AUDIT_D1_ID", uuid],
  ["REPLACE_WITH_DRIVE_ID", "KARTE_DRIVE_ID", driveId],
  ["REPLACE_WITH_M1_TEST_FOLDER_ID", "KARTE_DRIVE_ROOT_FOLDER_ID", driveId],
];

function allowedList(name, validate) {
  const source = process.env[name] ?? "";
  if (!source.trim()) return "";
  const values = source.split(",").map(value => value.trim().toLowerCase());
  if (!values.every(validate)) throw new Error(`Invalid ${name}`);
  return [...new Set(values)].join(",");
}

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
  const generated = JSON.parse(config);
  if (domain) {
    if (domain !== domain.trim() || !validHostname(domain)) {
      throw new Error("Invalid KARTE_CUSTOM_DOMAIN");
    }
    generated.routes = [{ pattern: domain, custom_domain: true }];
  }
  const driveAuth = process.env.KARTE_DRIVE_AUTH;
  if (driveAuth) {
    if (driveAuth !== "service_account" && driveAuth !== "user_oauth") {
      throw new Error("Invalid KARTE_DRIVE_AUTH");
    }
    generated.vars.DRIVE_AUTH = driveAuth;
  }
  generated.vars.WEB_HOST = domain ?? "";
  generated.vars.WEB_ALLOWED_EMAILS = allowedList("KARTE_WEB_ALLOWED_EMAILS", validEmail);
  generated.vars.WEB_ALLOWED_DOMAINS = allowedList("KARTE_WEB_ALLOWED_DOMAINS", validHostname);
  const oauth = process.env.KARTE_MCP_OAUTH || "off";
  if (oauth !== "on" && oauth !== "off") throw new Error("Invalid KARTE_MCP_OAUTH");
  generated.vars.MCP_OAUTH = oauth;
  generated.vars.MCP_OAUTH_ALLOWED_EMAILS = allowedList("KARTE_MCP_OAUTH_ALLOWED_EMAILS", validEmail);
  writeFileSync("wrangler.ci.jsonc", JSON.stringify(generated, null, 2) + "\n");
}

try {
  generateConfig();
} catch (error) {
  // A JSON parse error can include input text.
  console.error(error instanceof SyntaxError ? "Invalid JSONC in wrangler.jsonc" : error.message);
  process.exitCode = 1;
}

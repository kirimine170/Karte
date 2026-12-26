import { writeFileSync } from "node:fs";
import { validEmail, validHostname } from "./allow-list.mjs";
import { readWranglerTemplate } from "./wrangler-template.mjs";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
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
  let config = JSON.stringify(readWranglerTemplate(), null, 2);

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
  const openSignup = process.env.KARTE_PERSONAL_OPEN_SIGNUP;
  if (openSignup) {
    if (openSignup !== "on" && openSignup !== "off") throw new Error("Invalid KARTE_PERSONAL_OPEN_SIGNUP");
    generated.vars.PERSONAL_OPEN_SIGNUP = openSignup;
  }
  generated.vars.PERSONAL_ALLOWED_EMAILS = allowedList("KARTE_PERSONAL_ALLOWED_EMAILS", validEmail);
  if (process.env.KARTE_ADMIN_EMAILS?.trim()) {
    generated.vars.ADMIN_EMAILS = allowedList("KARTE_ADMIN_EMAILS", validEmail);
  }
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

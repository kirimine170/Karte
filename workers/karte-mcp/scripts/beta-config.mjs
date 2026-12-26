import { writeFileSync } from "node:fs";
import { validEmail, validHostname } from "./allow-list.mjs";
import { readWranglerTemplate } from "./wrangler-template.mjs";

const accountId = /^[0-9a-f]{32}$/;
const databaseId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const driveId = /^[A-Za-z0-9_-]+$/;
const teamName = /^[a-z0-9](?:[a-z0-9-]{0,23}[a-z0-9])?$/;
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function object(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fields(value, names) {
  return object(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
}

function matches(value, pattern) {
  return typeof value === "string" && value === value.trim() && pattern.test(value);
}

function hostname(value) {
  return typeof value === "string" && value === value.trim() && value.length <= 253 && value.includes(".") &&
    value.split(".").every(part => label.test(part)) && !/(^|\.)workers\.dev$/.test(value);
}

function unique(used, value, kind) {
  if (used.has(value)) throw new Error(`Overlapping ${kind} in beta deployment registry`);
  used.add(value);
}

function allowList(value, validate) {
  if (value === undefined) return "";
  const entries = Array.isArray(value) && value.map(entry => typeof entry === "string" ? entry.trim().toLowerCase() : "");
  if (!entries || !entries.every(validate)) throw new Error("Invalid allow list in beta deployment registry");
  return [...new Set(entries)].join(",");
}

function registerTarget(value, used, team = false) {
  if (!object(value)) throw new Error("Invalid target in beta deployment registry");
  const { allowedEmails, allowedDomains, personalEmails, ...resources } = value;
  if ((!team && (Object.hasOwn(value, "allowedEmails") || Object.hasOwn(value, "allowedDomains") || Object.hasOwn(value, "personalEmails"))) ||
      !fields(resources, ["docsDatabaseId", "auditDatabaseId", "drive"]) ||
      !matches(value.docsDatabaseId, databaseId) || !matches(value.auditDatabaseId, databaseId)) {
    throw new Error("Missing or invalid database configuration in beta deployment registry");
  }
  allowList(allowedEmails, validEmail);
  allowList(personalEmails, validEmail);
  allowList(allowedDomains, validHostname);
  const drive = value.drive;
  if (!object(drive) || !matches(drive.rootFolderId, driveId) ||
      (drive.kind === "shared" ?
        !fields(drive, ["kind", "driveId", "rootFolderId"]) || !matches(drive.driveId, driveId) :
        drive.kind !== "my-drive" || drive.rootFolderId === "root" || !fields(drive, ["kind", "rootFolderId"]))) {
    throw new Error("Missing or invalid Drive configuration in beta deployment registry");
  }

  for (const id of [value.docsDatabaseId, value.auditDatabaseId]) {
    unique(used.databases, id.toLowerCase(), "D1 database");
  }
  if (drive.kind === "shared") unique(used.drive, drive.driveId, "Drive resource");
  unique(used.drive, drive.rootFolderId, "Drive resource");
}

function registry() {
  const value = JSON.parse(process.env.KARTE_BETA_TARGETS ?? "null");
  if (!object(value)) throw new Error("Missing or invalid beta deployment registry");
  const { saasZone, ...required } = value;
  if (!fields(required, ["accountId", "betaDomain", "production", "teams"]) ||
      !matches(value.accountId, accountId) || value.accountId !== process.env.CLOUDFLARE_ACCOUNT_ID ||
      !hostname(value.betaDomain) || !object(value.teams)) {
    throw new Error("Missing or invalid beta deployment registry or Cloudflare account");
  }
  if (saasZone !== undefined && !hostname(saasZone)) {
    throw new Error("Invalid SaaS zone in beta deployment registry");
  }

  const { production, teams } = value;
  if (!fields(production, ["hostname", "docsDatabaseId", "auditDatabaseId", "drive"]) || !hostname(production.hostname)) {
    throw new Error("Missing or invalid production exclusions in beta deployment registry");
  }
  const { hostname: productionHost, ...productionResources } = production;
  const used = { databases: new Set(), drive: new Set() };
  registerTarget(productionResources, used);
  const hosts = new Set([productionHost]);
  for (const team of Object.keys(teams)) {
    const host = `${team}.${value.betaDomain}`;
    if (!matches(team, teamName) || !hostname(host)) {
      throw new Error("Invalid beta team or hostname");
    }
    unique(hosts, host, "hostname");
  }
  for (const target of Object.values(teams)) {
    if (!object(target)) throw new Error("Invalid target in beta deployment registry");
    const { customHost, ...resources } = target;
    if (customHost !== undefined) {
      if (saasZone === undefined) throw new Error("A custom hostname requires a SaaS zone");
      if (!hostname(customHost) || customHost === saasZone) {
        throw new Error("Invalid custom hostname in beta deployment registry");
      }
      unique(hosts, customHost, "hostname");
    }
    registerTarget(resources, used, true);
  }
  return value;
}

function config(team) {
  const targets = registry();
  if (!matches(team, teamName) || !Object.hasOwn(targets.teams, team)) {
    throw new Error("Unknown beta team");
  }

  const template = readWranglerTemplate();
  const name = `karte-mcp-beta-${team}`;
  const target = targets.teams[team];
  const host = target.customHost ?? `${team}.${targets.betaDomain}`;
  const emails = allowList(target.allowedEmails, validEmail);
  const shared = target.drive.kind === "shared";
  const names = { DB: "docs", AUDIT: "audit" };
  const ids = { DB: target.docsDatabaseId, AUDIT: target.auditDatabaseId };
  if (template.d1_databases?.length !== 2 ||
      !Object.keys(names).every(name => template.d1_databases.some(item => item.binding === name))) {
    throw new Error("Missing DB or AUDIT in Wrangler template");
  }

  return {
    name,
    account_id: targets.accountId,
    main: template.main,
    assets: template.assets,
    compatibility_date: template.compatibility_date,
    compatibility_flags: template.compatibility_flags,
    workers_dev: false,
    preview_urls: false,
    routes: target.customHost
      ? [{ pattern: `${host}/*`, zone_name: targets.saasZone }]
      : [{ pattern: host, custom_domain: true }],
    d1_databases: template.d1_databases.map(binding => ({
      ...binding,
      database_name: `${name}-${names[binding.binding]}`,
      database_id: ids[binding.binding].toLowerCase(),
    })),
    triggers: template.triggers,
    vars: {
      BETA_HOST: host,
      WEB_HOST: host,
      WEB_ALLOWED_EMAILS: emails,
      ADMIN_EMAILS: "",
      PERSONAL_OPEN_SIGNUP: "off",
      PERSONAL_ALLOWED_EMAILS: allowList(target.personalEmails, validEmail),
      WEB_ALLOWED_DOMAINS: allowList(target.allowedDomains, validHostname),
      MCP_OAUTH: emails ? "on" : "off",
      MCP_OAUTH_ALLOWED_EMAILS: emails,
      DRIVE_KIND: target.drive.kind,
      DRIVE_AUTH: shared ? "service_account" : "user_oauth",
      DRIVE_ID: shared ? target.drive.driveId : "",
      DRIVE_ROOT_FOLDER_ID: target.drive.rootFolderId,
    },
  };
}

try {
  if (process.argv.length !== 3) throw new Error("Usage: node scripts/beta-config.mjs <team>");
  const generated = config(process.argv[2]);
  writeFileSync("wrangler.beta.jsonc", JSON.stringify(generated, null, 2) + "\n");
} catch (error) {
  // A JSON parse error can contain registry input.
  console.error(error instanceof SyntaxError ? "Invalid JSON in beta registry or Wrangler template" : error.message);
  process.exitCode = 1;
}

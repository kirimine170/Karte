import { writeFileSync } from "node:fs";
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

function registerTarget(value, used) {
  if (!fields(value, ["docsDatabaseId", "auditDatabaseId", "drive"]) ||
      !matches(value.docsDatabaseId, databaseId) || !matches(value.auditDatabaseId, databaseId)) {
    throw new Error("Missing or invalid database configuration in beta deployment registry");
  }
  const drive = value.drive;
  if (!object(drive) || !matches(drive.rootFolderId, driveId) ||
      (drive.kind === "shared" ?
        !fields(drive, ["kind", "driveId", "rootFolderId"]) || !matches(drive.driveId, driveId) :
        drive.kind !== "my-drive" || !fields(drive, ["kind", "rootFolderId"]))) {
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
  if (!fields(value, ["accountId", "betaDomain", "production", "teams"]) ||
      !matches(value.accountId, accountId) || value.accountId !== process.env.CLOUDFLARE_ACCOUNT_ID ||
      !hostname(value.betaDomain) || !object(value.teams)) {
    throw new Error("Missing or invalid beta deployment registry or Cloudflare account");
  }

  const { production, teams } = value;
  if (!fields(production, ["hostname", "docsDatabaseId", "auditDatabaseId", "drive"]) || !hostname(production.hostname)) {
    throw new Error("Missing or invalid production exclusions in beta deployment registry");
  }
  const { hostname: productionHost, ...productionResources } = production;
  const used = { databases: new Set(), drive: new Set() };
  registerTarget(productionResources, used);
  for (const [team, target] of Object.entries(teams)) {
    const host = `${team}.${value.betaDomain}`;
    if (!matches(team, teamName) || !hostname(host) || host === productionHost) {
      throw new Error("Invalid beta team or overlapping production hostname");
    }
    registerTarget(target, used);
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
  const host = `${team}.${targets.betaDomain}`;
  const target = targets.teams[team];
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
    compatibility_date: template.compatibility_date,
    compatibility_flags: template.compatibility_flags,
    workers_dev: false,
    preview_urls: false,
    routes: [{ pattern: host, custom_domain: true }],
    d1_databases: template.d1_databases.map(binding => ({
      ...binding,
      database_name: `${name}-${names[binding.binding]}`,
      database_id: ids[binding.binding].toLowerCase(),
    })),
    triggers: template.triggers,
    vars: {
      BETA_HOST: host,
      WEB_HOST: host,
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

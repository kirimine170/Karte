import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./beta-config.mjs", import.meta.url));
const template = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
const db = suffix => `10000000-1000-4000-8000-${String(suffix).padStart(12, "0")}`;
const target = (prefix, docs, audit) => ({
  docsDatabaseId: db(docs),
  auditDatabaseId: db(audit),
  drive: { kind: "shared", driveId: `${prefix}-drive`, rootFolderId: `${prefix}-root` },
});
const inventory = () => ({
  accountId: "1".repeat(32),
  betaDomain: "beta.example.com",
  production: { hostname: "karte.example.com", ...target("prod", 1, 2) },
  teams: {
    alpha: { ...target("alpha", 3, 4), allowedEmails: [" Reader@Example.com ", "reader@example.com"], allowedDomains: [" Example.org "] },
    bravo: { ...target("bravo", 5, 6), drive: { kind: "my-drive", rootFolderId: "bravo-root" } },
  },
});

function run(t, team = "alpha", data = inventory(), account = data.accountId) {
  const cwd = mkdtempSync(join(tmpdir(), "karte-beta-config-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "wrangler.jsonc"), template);
  const result = spawnSync(process.execPath, [script, team], {
    cwd, encoding: "utf8", env: { KARTE_BETA_TARGETS: JSON.stringify(data), CLOUDFLARE_ACCOUNT_ID: account },
  });
  const path = join(cwd, "wrangler.beta.jsonc");
  return { result, output: existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : undefined };
}

test("generates separate Worker, D1, host and Drive configuration for two invited teams", t => {
  const data = inventory();
  data.teams.bravo.personalEmails = [" Solo@Example.COM ", "solo@example.com"];
  const a = run(t, "alpha", data);
  const b = run(t, "bravo", data);
  for (const [team, result] of [["alpha", a], ["bravo", b]]) {
    assert.equal(result.result.status, 0, result.result.stderr);
    const config = result.output;
    assert.equal(config.name, `karte-mcp-beta-${team}`);
    assert.equal(config.account_id, inventory().accountId);
    assert.deepEqual(config.routes, [{ pattern: `${team}.beta.example.com`, custom_domain: true }]);
    assert.equal(config.vars.BETA_HOST, config.routes[0].pattern);
    assert.equal(config.vars.WEB_HOST, config.vars.BETA_HOST);
    assert.equal(config.vars.ADMIN_EMAILS, "");
    assert.equal(config.workers_dev, false);
    assert.equal(config.preview_urls, false);
    assert.equal(config.assets.binding, "ASSETS");
    assert.equal(config.assets.run_worker_first, true);
    assert.deepEqual(config.d1_databases.map(({ binding, database_name, database_id }) => [binding, database_name, database_id]), [
      ["DB", `karte-mcp-beta-${team}-docs`, inventory().teams[team].docsDatabaseId],
      ["AUDIT", `karte-mcp-beta-${team}-audit`, inventory().teams[team].auditDatabaseId],
    ]);
  }
  assert.equal(a.output.vars.WEB_ALLOWED_EMAILS, "reader@example.com");
  assert.equal(a.output.vars.WEB_ALLOWED_DOMAINS, "example.org");
  assert.equal(a.output.vars.MCP_OAUTH, "on");
  assert.equal(a.output.vars.MCP_OAUTH_ALLOWED_EMAILS, "reader@example.com");
  assert.equal(b.output.vars.WEB_ALLOWED_EMAILS, "");
  assert.equal(b.output.vars.PERSONAL_OPEN_SIGNUP, "off");
  assert.equal(b.output.vars.PERSONAL_ALLOWED_EMAILS, "solo@example.com");
  assert.equal(b.output.vars.WEB_ALLOWED_DOMAINS, "");
  assert.equal(b.output.vars.MCP_OAUTH, "off");
  assert.equal(b.output.vars.MCP_OAUTH_ALLOWED_EMAILS, "");
  assert.equal(a.output.vars.DRIVE_KIND, "shared");
  assert.equal(a.output.vars.DRIVE_AUTH, "service_account");
  assert.equal(a.output.vars.DRIVE_ID, "alpha-drive");
  assert.equal(a.output.vars.DRIVE_ROOT_FOLDER_ID, "alpha-root");
  assert.equal(b.output.vars.DRIVE_KIND, "my-drive");
  assert.equal(b.output.vars.DRIVE_AUTH, "user_oauth");
  assert.equal(b.output.vars.DRIVE_ID, "");
  assert.equal(b.output.vars.DRIVE_ROOT_FOLDER_ID, "bravo-root");
});

test("uses an exact SaaS route for a team with a custom hostname", t => {
  const data = inventory();
  data.saasZone = "example.com";
  data.teams.alpha.customHost = "karte.example.org";

  const { result, output } = run(t, "alpha", data);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(output.routes, [{ pattern: "karte.example.org/*", zone_name: "example.com" }]);
  assert.equal(output.vars.BETA_HOST, "karte.example.org");
  assert.equal(output.vars.WEB_HOST, "karte.example.org");

  const bravo = run(t, "bravo", data);
  assert.equal(bravo.result.status, 0, bravo.result.stderr);
  assert.deepEqual(bravo.output.routes, [{ pattern: "bravo.beta.example.com", custom_domain: true }]);
});

for (const [description, change, message] of [
  ["a missing SaaS zone", data => { delete data.saasZone; }, /requires a SaaS zone/],
  ["an invalid SaaS zone", data => { data.saasZone = "*.example.com"; }, /Invalid SaaS zone/],
  ["the SaaS zone itself", data => { data.teams.alpha.customHost = data.saasZone; }, /Invalid custom hostname/],
  ["a wildcard hostname", data => { data.teams.alpha.customHost = "*/*"; }, /Invalid custom hostname/],
  ["a URL", data => { data.teams.alpha.customHost = "https://karte.example.org"; }, /Invalid custom hostname/],
  ["the production hostname", data => { data.teams.alpha.customHost = data.production.hostname; }, /Overlapping hostname/],
  ["its own default hostname", data => { data.teams.alpha.customHost = "alpha.beta.example.com"; }, /Overlapping hostname/],
  ["another team's default hostname", data => {
    data.teams.alpha.customHost = "bravo.beta.example.com";
    data.teams.bravo.customHost = "bravo.example.org";
  }, /Overlapping hostname/],
  ["another team's custom hostname", data => {
    data.teams.bravo.customHost = data.teams.alpha.customHost;
  }, /Overlapping hostname/],
]) {
  test(`refuses a custom hostname configuration with ${description}`, t => {
    const data = inventory();
    data.saasZone = "example.com";
    data.teams.alpha.customHost = "karte.example.org";
    change(data);
    const { result, output } = run(t, "alpha", data);
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(output, undefined);
  });
}

for (const [description, change] of [
  ["a production database", data => { data.teams.alpha.auditDatabaseId = data.production.docsDatabaseId; }],
  ["another team's database (case insensitive)", data => {
    const shared = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    data.teams.bravo.docsDatabaseId = shared;
    data.teams.alpha.docsDatabaseId = shared.toUpperCase();
  }],
  ["the same database for docs and audit", data => { data.teams.alpha.auditDatabaseId = data.teams.alpha.docsDatabaseId; }],
  ["the production shared Drive", data => { data.teams.alpha.drive.driveId = data.production.drive.driveId; }],
  ["a My Drive root alias", data => { data.teams.bravo.drive.rootFolderId = "root"; }],
  ["another team's shared Drive", data => { data.teams.bravo.drive = { ...data.teams.alpha.drive, rootFolderId: "bravo-root" }; }],
  ["another team's folder", data => { data.teams.bravo.drive.rootFolderId = data.teams.alpha.drive.rootFolderId; }],
  ["the production hostname", data => { data.production.hostname = "alpha.beta.example.com"; }],
  ["a workers.dev beta domain", data => { data.betaDomain = "workers.dev"; }],
  ["a missing production exclusion", data => { delete data.production; }],
  ["an invalid email", data => { data.teams.bravo.allowedEmails = ["synthetic-secret"]; }],
  ["a wildcard domain", data => { data.teams.alpha.allowedDomains = ["*.example.com"]; }],
  ["a non-array allow list", data => { data.teams.alpha.allowedEmails = "reader@example.com"; }],
  ["a secret embedded in the registry", data => { data.teams.alpha.secret = "synthetic-secret"; }],
]) {
  test(`refuses ${description}`, t => {
    const data = inventory();
    change(data);
    const { result, output } = run(t, "alpha", data);
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stderr, /synthetic-secret/);
    assert.equal(output, undefined);
  });
}

test("requires an enrolled team and the selected Cloudflare account", t => {
  for (const [team, account] of [["unknown", inventory().accountId], ["alpha", "2".repeat(32)]]) {
    const { result, output } = run(t, team, inventory(), account);
    assert.equal(result.status, 1);
    assert.equal(output, undefined);
  }
});

test("empty email list keeps MCP OAuth off even when web domains are allowed", t => {
  const data = inventory();
  data.teams.alpha.allowedEmails = [];
  const { result, output } = run(t, "alpha", data);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(output.vars.WEB_ALLOWED_EMAILS, "");
  assert.equal(output.vars.WEB_ALLOWED_DOMAINS, "example.org");
  assert.equal(output.vars.MCP_OAUTH, "off");
  assert.equal(output.vars.MCP_OAUTH_ALLOWED_EMAILS, "");
});

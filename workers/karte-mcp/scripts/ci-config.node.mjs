import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("./ci-config.mjs", import.meta.url));
// A fixed copy of the committed placeholders. The local wrangler.jsonc may hold real IDs.
const template = `{
  "name": "karte-mcp",
  "main": "src/index.ts",
  // A comment with a URL: https://example.com/a
  "d1_databases": [
    { "binding": "DB", "database_name": "karte-docs", "database_id": "REPLACE_WITH_DOCS_ID", "migrations_dir": "migrations" },
    { "binding": "AUDIT", "database_name": "karte-audit", "database_id": "REPLACE_WITH_AUDIT_ID", "migrations_dir": "migrations-audit" }
  ],
  "vars": {
    "PERSONAL_OPEN_SIGNUP": "on",
    "ADMIN_EMAILS": "shizuku.kirimine@hacksick.com",
    "DRIVE_ID": "REPLACE_WITH_DRIVE_ID",
    "DRIVE_ROOT_FOLDER_ID": "REPLACE_WITH_M1_TEST_FOLDER_ID"
  }
}
`;
const ids = {
  KARTE_DOCS_D1_ID: "11111111-1111-4111-8111-111111111111",
  KARTE_AUDIT_D1_ID: "22222222-2222-4222-8222-222222222222",
  KARTE_DRIVE_ID: "test-drive_1",
  KARTE_DRIVE_ROOT_FOLDER_ID: "test-folder_2",
};

function generate(t, source = template, env = ids) {
  const cwd = mkdtempSync(join(tmpdir(), "karte-config-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, "wrangler.jsonc"), source);
  const result = spawnSync(process.execPath, [scriptPath], { cwd, env, encoding: "utf8" });
  return { result, output: join(cwd, "wrangler.ci.jsonc") };
}

test("replaces the D1 and Drive placeholders", (t) => {
  const { result, output } = generate(t);
  assert.equal(result.status, 0, result.stderr);
  const text = readFileSync(output, "utf8");
  assert.doesNotMatch(text, /REPLACE_WITH_/);
  const config = JSON.parse(text);
  assert.deepEqual(
    Object.fromEntries(config.d1_databases.map((db) => [db.database_name, db.database_id])),
    { "karte-docs": ids.KARTE_DOCS_D1_ID, "karte-audit": ids.KARTE_AUDIT_D1_ID },
  );
  assert.equal(config.vars.WEB_HOST, "");
  assert.equal(config.vars.MCP_OAUTH, "off");
  assert.equal(config.vars.MCP_OAUTH_ALLOWED_EMAILS, "");
  assert.equal(config.vars.WEB_ALLOWED_EMAILS, "");
  assert.equal(config.vars.ADMIN_EMAILS, "shizuku.kirimine@hacksick.com");
  assert.equal(config.vars.PERSONAL_OPEN_SIGNUP, "on");
  assert.equal(config.vars.PERSONAL_ALLOWED_EMAILS, "");
  assert.equal(config.vars.WEB_ALLOWED_DOMAINS, "");
  assert.equal(config.vars.DRIVE_ID, ids.KARTE_DRIVE_ID);
  assert.equal(config.vars.DRIVE_ROOT_FOLDER_ID, ids.KARTE_DRIVE_ROOT_FOLDER_ID);
});

test("rejects a remaining placeholder", (t) => {
  const source = template.replace('"vars": {', '"vars": { "EXTRA": "REPLACE_WITH_EXTRA",');
  const { result, output } = generate(t, source);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unreplaced placeholder/);
  assert.equal(existsSync(output), false);
});

for (const [name, value] of Object.entries({
  KARTE_DOCS_D1_ID: "not-a-uuid",
  KARTE_AUDIT_D1_ID: ids.KARTE_AUDIT_D1_ID + "\n",
  KARTE_DRIVE_ID: "drive/invalid",
  KARTE_DRIVE_ROOT_FOLDER_ID: "",
})) {
  test(`rejects an invalid or missing ${name}`, (t) => {
    const { result, output } = generate(t, template, { ...ids, [name]: value });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `Missing or invalid ${name}`);
    assert.equal(existsSync(output), false);
  });
}

test("adds a custom domain when configured", (t) => {
  const { result, output } = generate(t, template.replace('"main":', '"workers_dev": true, "main":'),
    { ...ids, KARTE_CUSTOM_DOMAIN: "karte.example.com" });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(config.workers_dev, true);
  assert.equal(config.vars.WEB_HOST, "karte.example.com");
  assert.deepEqual(config.routes, [{ pattern: "karte.example.com", custom_domain: true }]);
});

test("omits routes when the custom domain is empty", (t) => {
  const { result, output } = generate(t, template, { ...ids, KARTE_CUSTOM_DOMAIN: "" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(Object.hasOwn(JSON.parse(readFileSync(output, "utf8")), "routes"), false);
});

for (const domain of ["https://karte.example.com", "karte.example.com/mcp", "*.example.com", "-karte.example.com", "karte.example.com\n"]) {
  test(`rejects the custom domain ${JSON.stringify(domain)}`, (t) => {
    const { result, output } = generate(t, template, { ...ids, KARTE_CUSTOM_DOMAIN: domain });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), "Invalid KARTE_CUSTOM_DOMAIN");
    assert.equal(existsSync(output), false);
  });
}

test("normalizes the web allowlists", (t) => {
  const { result, output } = generate(t, template, {
    ...ids,
    KARTE_MCP_OAUTH: "on",
    KARTE_ADMIN_EMAILS: " Admin@Example.COM , owner@example.com, admin@example.com ",
    KARTE_MCP_OAUTH_ALLOWED_EMAILS: " Owner@Example.COM , owner@example.com ",
    KARTE_WEB_ALLOWED_EMAILS: " Reader+Test@Example.COM , writer@example.org, reader+test@example.com ",
    KARTE_WEB_ALLOWED_DOMAINS: " EXAMPLE.COM , example.org ",
    KARTE_PERSONAL_ALLOWED_EMAILS: " Solo@Example.COM , solo@example.com ",
  });
  assert.equal(result.status, 0, result.stderr);
  const { vars } = JSON.parse(readFileSync(output, "utf8"));
  assert.equal(vars.MCP_OAUTH, "on");
  assert.equal(vars.MCP_OAUTH_ALLOWED_EMAILS, "owner@example.com");
  assert.equal(vars.ADMIN_EMAILS, "admin@example.com,owner@example.com");
  assert.equal(vars.WEB_ALLOWED_EMAILS, "reader+test@example.com,writer@example.org");
  assert.equal(vars.WEB_ALLOWED_DOMAINS, "example.com,example.org");
  assert.equal(vars.PERSONAL_ALLOWED_EMAILS, "solo@example.com");
});

test("keeps the template admin list when the override is blank", (t) => {
  const { result, output } = generate(t, template, { ...ids, KARTE_ADMIN_EMAILS: " " });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(readFileSync(output, "utf8")).vars.ADMIN_EMAILS, "shizuku.kirimine@hacksick.com");
});

for (const [name, value] of [
  ["KARTE_ADMIN_EMAILS", "admin@example.com,"],
  ["KARTE_MCP_OAUTH", "true"],
  ["KARTE_MCP_OAUTH_ALLOWED_EMAILS", "@example.com"],
  ["KARTE_WEB_ALLOWED_EMAILS", "@example.com"],
  ["KARTE_PERSONAL_ALLOWED_EMAILS", "@example.com"],
  ["KARTE_WEB_ALLOWED_EMAILS", "reader@example.com,"],
  ["KARTE_WEB_ALLOWED_EMAILS", "reader@example.com@other.example"],
  ["KARTE_WEB_ALLOWED_DOMAINS", "*.example.com"],
  ["KARTE_WEB_ALLOWED_DOMAINS", "https://example.com"],
  ["KARTE_WEB_ALLOWED_DOMAINS", "example.com,,example.org"],
]) {
  test(`rejects ${JSON.stringify(value)} for ${name}`, (t) => {
    const { result, output } = generate(t, template, { ...ids, [name]: value });
    assert.equal(result.status, 1);
    assert.equal(result.stderr.trim(), `Invalid ${name}`);
    assert.equal(existsSync(output), false);
  });
}

for (const mode of ["", "service_account", "user_oauth"]) {
  test(`generates Drive auth for ${JSON.stringify(mode)}`, (t) => {
    const { result, output } = generate(t, template, { ...ids, KARTE_DRIVE_AUTH: mode });
    assert.equal(result.status, 0, result.stderr);
    const { vars } = JSON.parse(readFileSync(output, "utf8"));
    assert.equal(vars.DRIVE_AUTH, mode || undefined);
  });
}

test("rejects an invalid Drive auth mode", (t) => {
  const { result, output } = generate(t, template, { ...ids, KARTE_DRIVE_AUTH: " user_oauth" });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), "Invalid KARTE_DRIVE_AUTH");
  assert.equal(existsSync(output), false);
});

test("validates the personal signup override", (t) => {
  for (const value of ["", "on", "off"]) {
    const { result, output } = generate(t, template, { ...ids, KARTE_PERSONAL_OPEN_SIGNUP: value });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(readFileSync(output, "utf8")).vars.PERSONAL_OPEN_SIGNUP, value || "on");
  }
  const { result, output } = generate(t, template, { ...ids, KARTE_PERSONAL_OPEN_SIGNUP: "ON" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Invalid KARTE_PERSONAL_OPEN_SIGNUP/);
  assert.equal(existsSync(output), false);
});

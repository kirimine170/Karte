import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const scriptPath = fileURLToPath(new URL("./ci-config.mjs", import.meta.url));
const template = readFileSync(new URL("../wrangler.jsonc", import.meta.url), "utf8");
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

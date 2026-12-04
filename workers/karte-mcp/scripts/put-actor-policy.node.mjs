import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./put-actor-policy.mjs", import.meta.url));

test("actor updates preserve the rest of the policy and reject invalid grants", () => {
  const directory = mkdtempSync(join(tmpdir(), "karte-actor-policy-"));
  const path = join(directory, "grant.json");
  const database = new DatabaseSync(":memory:");
  try {
    const existing = { sensitivity_ceiling: "internal", projects: ["*"], capabilities: ["read", "write"] };
    const muse = { sensitivity_ceiling: "public", projects: ["other"], capabilities: ["search", "read"] };
    const policy = { protocol_version: "1.0", master_projects: ["other"], actors: { "agent:grok": existing } };
    database.exec("CREATE TABLE config (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    database.prepare("INSERT INTO config VALUES ('policy', ?)").run(JSON.stringify(policy));
    const run = grant => {
      writeFileSync(path, JSON.stringify(grant));
      return spawnSync(process.execPath, [script, "agent:muse:smoke", path], { encoding: "utf8" });
    };
    const rejected = run({ ...muse, capabilities: ["invalid"] });
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, "");
    for (const grant of [muse, { ...muse, capabilities: ["read"] }]) {
      const result = run(grant);
      assert.equal(result.status, 0, result.stderr);
      database.exec(result.stdout);
      const updated = JSON.parse(database.prepare("SELECT value FROM config").get().value);
      assert.deepEqual(updated, { ...policy, actors: { "agent:grok": existing, "agent:muse:smoke": grant } });
    }
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

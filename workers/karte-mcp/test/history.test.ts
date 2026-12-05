import { beforeEach, expect, test, vi } from "vitest";
import { encode, sha256 } from "../src/shared";
import { actor, call, changeArgs, docID, env, member, mockDrive, now, policy, reason, rpc, setup } from "./helpers/history";

vi.mock("../src/drive/connect", () => ({ connectDrive: vi.fn() }));
beforeEach(setup);

const versions = (args = {}) => call("karte_history", { doc_id: docID, ...args });
const write = (content: string, args = {}) => call("karte_write_note", { member_id: member, slug: "synthetic", content, ...args });
const edit = (base: string) => call("karte_edit", {
  ...changeArgs(base), replace_text: { old: "前", new: "今" },
});

test("records new writes, full updates and edits with hashes of the exact files", async () => {
  const drive = mockDrive();
  const created = await write("最初の本文");
  expect(created.failed).toBe(false);
  const first = drive.stored();
  const updated = await write("前の本文", { base_sha256: created.payload.sha256, change_summary: reason });
  expect(updated.failed).toBe(false);
  const second = drive.stored();
  const edited = await edit(updated.payload.sha256);
  expect(edited.failed).toBe(false);
  const third = drive.stored();

  const { results } = await env.DB.prepare("SELECT * FROM doc_history ORDER BY version").all();
  for (const [index, source] of [first, second, third].entries()) {
    const sha = await sha256(encode(source));
    expect(results[index]).toEqual({
      doc_id: docID, version: index + 1, sha256: sha, member_id: member, actor,
      change_summary: index === 0 ? null : reason, created_at: expect.stringMatching(/^\d{4}-.*Z$/), content: source,
    });
  }
  const listed = await versions();
  expect(listed.payload.status).toBe("ok");
  expect(listed.payload.results).toEqual([...results].reverse().map(({ content, actor, doc_id, ...row }) => row));
  expect(await versions({ version: 2 })).toEqual({
    failed: false, payload: { status: "ok", revision: { ...listed.payload.results[1], content: second } },
  });
  expect((await versions({ version: 4 })).payload).toEqual({ status: "not_found", code: "version_not_found", revision: null });
  expect((await versions({ limit: 1 })).payload.results).toEqual(listed.payload.results.slice(0, 1));

  const audit = await env.AUDIT.prepare("SELECT * FROM write_audit_events").all();
  expect(audit.results).toHaveLength(3);
  expect(JSON.stringify(audit.results)).not.toMatch(/本文|今の状態を反映した/);
});

test("seeds version 1 from the original file on the first update", async () => {
  const note = await mockDrive().seed();
  expect((await versions()).payload).toEqual({ status: "ok", results: [], code: "no_history" });
  const edited = await edit(note.hash);
  expect(edited.failed).toBe(false);
  expect((await versions()).payload.results.map((row: { version: number }) => row.version)).toEqual([2, 1]);
  expect((await versions({ version: 1 })).payload.revision).toEqual({
    version: 1, sha256: note.hash, created_at: new Date(now).toISOString(), member_id: member,
    change_summary: "履歴の記録を始める前の版", content: note.source,
  });
  expect(edited.payload.sha256).toBe(await sha256(encode(note.stored())));
});

test("keeps only the latest 50 full versions and defaults to listing 20", async () => {
  mockDrive();
  let saved = await write("初版");
  expect(saved.failed).toBe(false);
  for (let version = 2; version <= 52; version++) {
    saved = await write(`変更 ${version}`, { base_sha256: saved.payload.sha256, change_summary: reason });
    expect(saved.failed).toBe(false);
    if (version === 51) {
      const rows = (await versions({ limit: 50 })).payload.results;
      expect(rows.map((row: { version: number }) => row.version)).toEqual(Array.from({ length: 50 }, (_, i) => 51 - i));
    }
  }
  expect((await versions()).payload.results.map((row: { version: number }) => row.version))
    .toEqual(Array.from({ length: 20 }, (_, i) => 52 - i));
  expect((await versions({ version: 2 })).payload.code).toBe("version_not_found");
});

test.each([
  ["before history", "CREATE TRIGGER fail_write BEFORE INSERT ON search_bodies BEGIN SELECT RAISE(ABORT, 'test'); END"],
  ["during history", "CREATE TRIGGER fail_write BEFORE INSERT ON doc_history WHEN NEW.version = 2 BEGIN SELECT RAISE(ABORT, 'test'); END"],
  ["after history", "CREATE TRIGGER fail_write BEFORE UPDATE ON sync_state BEGIN SELECT RAISE(ABORT, 'test'); END"],
])("rolls back the index and history when the batch fails %s", async (_phase, trigger) => {
  const note = await mockDrive().seed();
  await env.DB.prepare(trigger).run();
  expect(await edit(note.hash)).toMatchObject({ failed: true, payload: { code: "edit_failed" } });
  expect((await call("karte_read", { doc_id: docID })).payload.document).toMatchObject({ sha256: note.hash, body: "前の本文" });
  expect((await call("karte_search", { query: "今の本文" })).payload.results).toEqual([]);
  expect(await env.DB.prepare("SELECT count(*) AS count FROM doc_history").first("count")).toBe(0);
  expect(note.stored()).toContain("今の本文");
});

test("uses current read authorization for the list and for all versions", async () => {
  mockDrive();
  const created = await write("公開できる前の本文", { sensitivity: "public" });
  expect(created.failed).toBe(false);
  const updated = await write("今の本文", {
    base_sha256: created.payload.sha256, sensitivity: "internal", tags: ["秘密"], change_summary: reason,
  });
  expect(updated.failed).toBe(false);
  const missing = { doc_id: "missing" };
  for (const grant of [
    { sensitivity_ceiling: "public" }, { projects: ["legacy"] }, { denied_tags: ["秘密"] },
    { allowed_tags: ["許可"] }, { provenance_types: ["decision"] }, { capabilities: ["search", "write"] },
  ]) {
    await policy(grant);
    for (const args of [{}, { version: 1 }]) {
      expect(await versions(args)).toEqual(await versions({ ...args, ...missing }));
      expect((await versions(args)).payload.status).toBe("denied");
    }
  }
  await policy({ capabilities: ["read"] });
  const listing = await rpc<{ tools: unknown[] }>("tools/list");
  expect(listing.tools).toContainEqual(expect.objectContaining({
    name: "karte_history",
    annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  }));
  expect((await versions({ version: 1 })).payload.revision.content).toContain("公開できる前の本文");
  for (const args of [{ limit: 0 }, { limit: 51 }, { version: 0 }, { version: 1.5 }]) {
    expect((await versions(args)).failed).toBe(true);
  }
});

test("stores and returns a full version at the Drive byte limit", async () => {
  const sample = await mockDrive().seed(docID, {}, "x");
  const body = "x".repeat(512 * 1024 - encode(sample.source).length + 1);
  const note = await mockDrive().seed(docID, {}, body);
  const updated = await write("小さくした本文", { base_sha256: note.hash, change_summary: reason });
  expect(updated.failed).toBe(false);
  const { revision } = (await versions({ version: 1 })).payload;
  expect(revision.content).toBe(note.source);
  expect(encode(revision.content).byteLength).toBe(512 * 1024);
  expect(revision.sha256).toBe(await sha256(encode(revision.content)));
});

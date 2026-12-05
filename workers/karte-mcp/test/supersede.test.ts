import { beforeEach, expect, test, vi } from "vitest";
import { frontmatter } from "../src/sync/document";
import { call, changeArgs, docID, env, member, mockDrive, now, policy, reason, setup, targetID } from "./helpers/history";

vi.mock("../src/drive/connect", () => ({ connectDrive: vi.fn() }));
beforeEach(setup);

const mark = (hash: string, args = {}) => call("karte_supersede", {
  ...changeArgs(hash), superseded_by: targetID, ...args,
});
const search = (include_superseded?: boolean) => call("karte_search", { query: "前の本文", include_superseded });
const read = () => call("karte_read", { doc_id: docID });

test("marks a note, keeps it readable, and restores it with undo", async () => {
  const drive = mockDrive();
  const note = await drive.seed();
  await drive.seed(targetID, {}, "新しい文書");
  expect((await search()).payload.results).toHaveLength(1);
  const marked = await mark(note.hash);
  expect(marked).toMatchObject({ failed: false, payload: { action: "superseded" } });
  const state = { status: "superseded", superseded_by: targetID };
  expect(frontmatter(note.stored())).toMatchObject({ rawBody: "前の本文", data: state });
  expect((await search()).payload.results).toEqual([]);
  expect((await search(true)).payload.results).toEqual([expect.objectContaining({ doc_id: docID, ...state })]);
  expect((await read()).payload.document).toMatchObject({ doc_id: docID, ...state });
  expect((await call("karte_search", { query: "前の本文", include_superseded: "true" })).failed).toBe(true);

  const restored = await call("karte_supersede", { ...changeArgs(marked.payload.sha256), undo: true });
  expect(restored).toMatchObject({ failed: false, payload: { action: "restored" } });
  expect(frontmatter(note.stored())?.data).toMatchObject({ status: "active", superseded_by: null });
  const { document } = (await read()).payload;
  expect(document).not.toHaveProperty("status");
  expect(document).not.toHaveProperty("superseded_by");
  expect((await search()).payload.results).toHaveLength(1);
  const { results } = (await call("karte_history", { doc_id: docID })).payload;
  expect(results.map((row: { sha256: string }) => row.sha256)).toEqual([restored.payload.sha256, marked.payload.sha256, note.hash]);
});

test.each([
  [docID, "karte_write_note", { slug: "synthetic" }],
  [`report-${member}-2026-01-02`, "karte_write_report", { date: "2026-01-02" }],
] as const)("preserves the mark on full replacement and edit of %s", async (id, tool, key) => {
  const drive = mockDrive();
  const source = await drive.seed(id);
  await drive.seed(targetID);
  const marked = await mark(source.hash, { doc_id: id });
  expect(marked.failed).toBe(false);
  const updated = await call(tool, {
    ...key, member_id: member, base_sha256: marked.payload.sha256, content: "書き直した本文", change_summary: reason,
  });
  expect(updated.failed).toBe(false);
  const edited = await call("karte_edit", {
    ...changeArgs(updated.payload.sha256, id), replace_text: { old: "書き直した", new: "一部を直した" },
  });
  expect(edited.failed).toBe(false);
  for (const version of [3, 4]) {
    const { revision } = (await call("karte_history", { doc_id: id, version })).payload;
    expect(frontmatter(revision.content)?.data).toMatchObject({ status: "superseded", superseded_by: targetID });
  }
  expect((await call("karte_read", { doc_id: id })).payload.document)
    .toMatchObject({ status: "superseded", superseded_by: targetID, body: "一部を直した本文" });
});

test("rejects bad arguments, an unavailable replacement, chains and cycles", async () => {
  const drive = mockDrive();
  const note = await drive.seed();
  const missing = await mark(note.hash);
  expect(missing).toMatchObject({ failed: true, payload: { code: "unauthorized" } });
  await drive.seed(targetID, { sensitivity: "confidential" });
  expect(await mark(note.hash)).toEqual(missing);
  for (const args of [
    { superseded_by: docID }, { superseded_by: undefined }, { undo: true }, { undo: "true" },
    { change_summary: undefined }, { base_sha256: undefined },
  ]) {
    expect(await mark(note.hash, args)).toMatchObject({ failed: true, payload: { code: "invalid_arguments" } });
  }
  const third = `note-${member}:third`;
  await drive.seed(third);
  await drive.seed(targetID, { status: "superseded", superseded_by: third });
  expect(await mark(note.hash)).toMatchObject({ failed: true, payload: { code: "invalid_arguments" } });
  expect(drive.update).not.toHaveBeenCalled();

  const target = await drive.seed(targetID);
  expect((await mark(note.hash)).failed).toBe(false);
  for (const superseded_by of [docID, third]) {
    expect(await mark(target.hash, { doc_id: targetID, superseded_by }))
      .toMatchObject({ failed: true, payload: { code: "invalid_arguments" } });
  }
  expect(drive.update).toHaveBeenCalledTimes(1);
});

test.each([
  [{ capabilities: ["read"] }, {}, {}, "unauthorized"],
  [{ capabilities: ["write"] }, {}, {}, "unauthorized"],
  [{ denied_tags: ["note"] }, {}, {}, "unauthorized"],
  [{ sensitivity_ceiling: "public" }, {}, {}, "unauthorized"],
  [{}, { author_id: "KT-9002" }, {}, "unauthorized"],
  [{}, {}, { member_id: "KT-9002" }, "member_mismatch"],
  [{}, {}, { doc_id: "note-KT-9002:synthetic", member_id: "KT-9002" }, "member_mismatch"],
] as const)("enforces write and ownership checks with %j %j %j", async (grant, metadata, args, code) => {
  const drive = mockDrive();
  const note = await drive.seed(docID, metadata);
  await drive.seed(targetID);
  await policy(grant);
  expect(await mark(note.hash, args)).toMatchObject({ failed: true, payload: { code } });
  expect(note.stored()).toBe(note.source);
});

test("keeps the old Worker insert compatible with all migrations", async () => {
  await env.DB.prepare(`INSERT OR REPLACE INTO docs
    (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256,
     md5, size, body, title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation, sender_id)
    VALUES ('old', 'content/old.md', 'old', 'Old', 'agents', 'note', 'internal', '[]', ?1, '',
      '', 3, 'old', 'old', '', '[]', 'agents', 'note', ?1, 0, NULL)`).bind(now).run();
  expect(await env.DB.prepare("SELECT status, superseded_by FROM docs WHERE doc_id = 'old'").first())
    .toEqual({ status: "active", superseded_by: null });
});

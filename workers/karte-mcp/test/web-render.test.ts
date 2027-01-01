import { expect, test } from "vitest";
import { assertSecurity, complete, db, origin, request } from "./web-fixtures";

test("loads Mermaid only on Team and Personal notes containing a Mermaid diagram", async () => {
  const plain = '$x^2$\n\n`data-mermaid="sample"`';
  const diagram = plain + "\n\n```mermaid\nflowchart TD\n A --> B\n```";
  const { cookie } = await complete();
  const headers = { Cookie: cookie };
  const post = (path: string, values: Record<string, string>) => request(path, {
    method: "POST", headers: { ...headers, Origin: origin }, body: new URLSearchParams(values),
  });
  expect((await post("/onboarding", { handle: "render-notes" })).status).toBe(303);

  for (const [id, body] of [["plain", plain], ["diagram", diagram]]) {
    await db.DB.prepare(`INSERT INTO docs
      (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256, md5, size, body,
        title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
      VALUES (?1, 'content/' || ?1 || '.md', ?1, ?1, 'example', 'note', 'internal', '[]', '2026-01-02',
        '', '', 0, ?2, ?1, '[]', '[]', 'example', 'note', '2026-01-02', 0)`).bind(id, body).run();
    const created = await post("/@render-notes/new", { title: id, body });
    expect(created.status).toBe(303);
    const personalPath = created.headers.get("Location")!;
    expect(personalPath).toMatch(/^\/@render-notes\/doc\//);

    for (const path of ["/doc/" + id, personalPath]) {
      const response = await request(path, { headers });
      expect(response.status).toBe(200);
      assertSecurity(response);
      const policy = response.headers.get("Content-Security-Policy")?.split("; ");
      expect(policy).toContain("style-src 'self'");
      expect(policy).toContain("script-src 'self'");
      const html = await response.text();
      expect(html).toContain('<span class="karte-math-inline"><span class="katex"><math');
      const scripts = ["/assets/theme.js", "/assets/print.js"];
      if (id === "diagram") {
        expect(html).toContain('<div class="karte-mermaid" data-mermaid="flowchart TD');
        scripts.push("/assets/mermaid/mermaid.min.js", "/_mermaid.js");
      } else {
        expect(html).not.toContain('<div class="karte-mermaid"');
      }
      expect(html.match(/<script\b[^>]*><\/script>/g)).toEqual(
        scripts.map(path => `<script src="${path}" defer></script>`),
      );
    }
  }
});

test("serves the bundled Mermaid script, license and same-origin bootstrap", async () => {
  const bundle = await request("/assets/mermaid/mermaid.min.js");
  expect(bundle.status).toBe(200);
  expect(bundle.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  expect(bundle.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect((await bundle.text()).length).toBeGreaterThan(1_000_000);

  const license = await request("/assets/mermaid/LICENSE");
  expect(license.status).toBe(200);
  expect(license.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(await license.text()).toContain("MIT License");

  const script = await request("/_mermaid.js");
  expect(script.status).toBe(200);
  assertSecurity(script);
  expect(script.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
  expect(await script.text()).toContain('securityLevel: "strict"');
});

import { expect, test } from "vitest";
import { assertSecurity, complete, db, env, origin, request } from "./web-fixtures";

const config = { ...env, DRIVE_ROOT_FOLDER_ID: "chart-root" };
const chart = '@chart(path="data/csv/performance.csv" x="x" y="y")';

function note(id: string, body: string, sensitivity = "internal") {
  return db.DB.prepare(`INSERT INTO docs
    (drive_file_id, path, doc_id, title, project, kind, sensitivity, tags, updated_at, sha256, md5, size, body,
      title_lower, tags_lower, policy_tags, project_lower, kind_lower, indexed_at, scan_generation)
    VALUES (?1, 'content/notes/' || ?1 || '.md', ?1, ?1, 'example', 'note', ?2, '[]', '2026-01-02', '', '', 0,
      ?3, ?1, '[]', '[]', 'example', 'note', '2026-01-02', 1)`).bind(id, sensitivity, body);
}

function csv(path: string, body: string | null, sensitivity = "internal", issue: string | null = null, id = path) {
  return db.DB.prepare("INSERT INTO csv_files VALUES (?, 'content/' || ?, ?, ?, ?, 1)").bind(id, path, sensitivity, body, issue);
}

function ready() {
  return db.DB.prepare("UPDATE sync_state SET root_id = 'chart-root', generation = 1, rebuild = 0");
}

test("renders four chart types, ordered captions and escaped labels on a Team note", async () => {
  const { cookie } = await complete({}, config);
  await db.DB.batch([
    ready(),
    note("charts", [
      "グラフの前",
      `@chart(path='data/csv/performance.csv' x=x y=y series=group title='A & "B" (<svg onload=x>)' xLabel='<X>' xUnit='&X' yLabel='<Y>' yUnit='&Y' note='<Note>' id=plot caption='<Caption>' source='<Source>' width=640 height=360)`,
      "グラフの後",
      '@chart(type="line" path="content/data/csv/performance.csv" x="x" y="y" series="group")',
      '@chart(type="bar" path="performance.csv" x="category" y="y" series="group")',
      '@chart(type="histogram" path="data/csv/performance.csv" x="x" bins="2")',
      "@import performance.csv",
    ].join("\n")),
    csv("data/csv/performance.csv", " x ,y,group,category\r\n3,12,A,<Jan>\r\n1,4,A,Feb\r\n2,-2,<&B>,<Jan>\r\n4,8,<&B>,Feb"),
    csv("notes/performance.csv", "x,y,group,category\n3,12,A,<Jan>\n1,4,<&B>,<Jan>\n2,-2,A,Feb"),
  ]);
  const response = await request("/doc/charts", { headers: { Cookie: cookie } }, config);
  expect(response.status).toBe(200);
  assertSecurity(response);
  const html = await response.text();
  expect([...html.matchAll(/data-chart-type="([^"]+)"/g)].map(match => match[1])).toEqual(["scatter", "line", "bar", "histogram"]);
  expect(html.match(/<strong>図 \d<\/strong>/g)).toEqual([1, 2, 3, 4].map(n => `<strong>図 ${n}</strong>`));
  expect(html).toContain('<figure class="karte-chart-figure" id="plot">');
  expect(html).toContain('<p>グラフの前</p>');
  expect(html).toContain('<p>グラフの後</p>');
  expect(html).toContain('viewBox="0 0 640 360" width="640" height="360"');
  expect(html).toContain('aria-label="A &amp; &quot;B&quot; (&lt;svg onload=x&gt;)"');
  for (const label of ["&lt;X&gt; (&amp;X)", "&lt;Y&gt; (&amp;Y)", "&lt;Note&gt;", "&lt;Caption&gt;", "&lt;Source&gt;", "&lt;&amp;B&gt;", "&lt;Jan&gt;"]) {
    expect(html).toContain(label);
  }
  expect(html).not.toMatch(/<svg onload|<\/?(?:Caption|Source|Jan|Note)\b|\sstyle=|NaN|Infinity/);
  // The first line series lists x=3 before x=1 in the CSV. Its polyline starts at the left edge.
  expect(html).toMatch(/<polyline class="chart-curve" points="72,[\d.]+ [\d.]+,52"/);
  expect(html).toContain('stroke-dasharray="8 4"');
  const bars = html.split('data-chart-type="bar"')[1].split('</svg>')[0];
  expect(bars.match(/class="chart-bar"/g)).toHaveLength(5); // Three values and two legend keys.
  expect(bars).toMatch(/class="chart-bar" data-series="0" [^>]+height="43\.143"/); // The negative bar starts at zero.
  const histogram = html.split('data-chart-type="histogram"')[1].split('</svg>')[0];
  expect(histogram.match(/class="chart-bar"/g)).toHaveLength(2);
  expect(histogram.match(/height="302"/g)).toHaveLength(2);
  expect(html).toContain('<table class="csv">');
});

test("keeps chart directives literal in code and reports unreadable or invalid charts in place", async () => {
  const { cookie } = await complete({}, config);
  const headers = { Cookie: cookie };
  const at = (path: string) => chart.replace("data/csv/performance.csv", path);
  await db.DB.batch([
    ready(),
    note("errors", [
      "```md", chart, "```", "", "~~~", chart, "~~~", "", "    " + chart, "", "`" + chart + "`", "",
      "``複数行のコード", chart, "ここまで``", "", "文中の " + chart, "", chart + " は記法の例です（散布図）", "",
      chart, at("missing.csv"), at("../outside.csv"), at("duplicate.csv"), at("private-error.csv"), at("broken.csv"),
      at("public.csv").replace('x="x"', 'x="absent"'), at("bad-number.csv"),
      '@chart(type="pie" path="public.csv" x="x" y="y")',
      '@chart(path="public.csv" x="x" y="y" width="12")',
      '@chart(path="public.csv" x="x" y="y" title="unclosed)',
      '@chart(path="public.csv" x="x" y="y"',
      at("public.csv"), "本文の続き",
    ].join("\n"), "public"),
    csv("data/csv/performance.csv", "x,y\n1,991122", "internal"),
    csv("notes/private-error.csv", null, "internal", "size"),
    csv("notes/broken.csv", 'x,y\n1,"broken', "public"),
    csv("notes/bad-number.csv", "x,y\n1,Infinity", "public"),
    csv("notes/duplicate.csv", "x,y\n1,991122", "public"),
    csv("notes/duplicate.csv", "x,y\n1,991122", "internal", null, "duplicate"),
    csv("notes/public.csv", "x,y\n2,3", "public"),
  ]);
  const response = await request("/doc/errors", { headers }, config);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html.match(/data-chart-type=/g)).toHaveLength(1);
  expect(html.match(/@chart\(path=&quot;data\/csv\/performance\.csv&quot;/g)).toHaveLength(7);
  expect(html.match(/CSV が見つからないか，表示できません．/g)).toHaveLength(5);
  expect(html).not.toMatch(/991122|CSV のサイズが大きすぎます/);
  expect(html).toContain("CSV の形式を確認してください．");
  expect(html).toContain("指定された列が CSV にありません．");
  expect(html).toContain("CSV の 2 行目に数値として読めない値があります．");
  expect(html).toContain("グラフの種類（type）を確認してください．");
  expect(html).toContain("グラフの幅（320〜2000），高さ（240〜1600），区間数（1〜100）を確認してください．");
  expect(html.match(/@chart の書き方を確認してください．/g)).toHaveLength(2);
  expect(html).toContain("<p>本文の続き</p>");

  const wrongRoot = await request("/doc/errors", { headers }, { ...config, DRIVE_ROOT_FOLDER_ID: "other-root" });
  expect(await wrongRoot.text()).not.toContain("data-chart-type=");
});

test("shows the chart directive as text in a Personal note even when Team has the CSV", async () => {
  const { cookie } = await complete({}, config);
  const headers = { Cookie: cookie, Origin: origin };
  const post = (path: string, values: Record<string, string>) => request(path, {
    method: "POST", headers, body: new URLSearchParams(values),
  }, config);
  expect((await post("/onboarding", { handle: "chart-notes" })).status).toBe(303);
  await db.DB.batch([ready(), csv("data/csv/performance.csv", "x,y\n2,991122", "public")]);
  const created = await post("/@chart-notes/new", { title: "グラフ", body: chart + "\n\n本文の続き" });
  expect(created.status).toBe(303);
  const response = await request(created.headers.get("Location")!, { headers }, config);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain('<p>@chart(path=&quot;data/csv/performance.csv&quot; x=&quot;x&quot; y=&quot;y&quot;)</p>');
  expect(html).toContain("<p>本文の続き</p>");
  expect(html).not.toMatch(/data-chart-type=|991122/);
});

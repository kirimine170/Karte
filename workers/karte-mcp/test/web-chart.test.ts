import { expect, test } from "vitest";
import { parseChart, renderChart } from "../src/web/chart";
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
  expect(histogram).toContain('viewBox="0 0 720 420" width="720" height="420"');
  expect(histogram.match(/class="chart-bar"/g)).toHaveLength(2);
  expect(histogram.match(/height="302"/g)).toHaveLength(2);
  expect(html).toContain('<table class="csv">');
});

test.each([
  {
    name: "a scatter plot with a large offset on both axes",
    type: "scatter",
    x: ["1000000", "1000000.2", "1000000.4", "1000000.6", "1000000.8", "1000001"],
    y: ["-1000001", "-1000000.8", "-1000000.6", "-1000000.4", "-1000000.2", "-1000000"],
  },
  {
    name: "a line chart with small differences and fractional values",
    type: "line",
    x: ["0.12345678", "0.12345679", "0.1234568", "0.12345681", "0.12345682", "0.12345683"],
    y: ["1e-8", "1.0000002e-8", "1.0000004e-8", "1.0000006e-8", "1.0000008e-8", "1.000001e-8"],
  },
  {
    name: "a histogram with close bin boundaries",
    type: "histogram",
    x: ["1000000", "1000000.2", "1000000.4", "1000000.6", "1000000.8", "1000001"],
    y: ["0", "0.2", "0.4", "0.6", "0.8", "1"],
  },
  {
    name: "a scatter plot with ordinary decimals",
    type: "scatter",
    x: ["0.1", "0.2", "0.3", "0.4", "0.5", "0.6"],
    y: ["-0.2", "-0.1", "0", "0.1", "0.2", "0.3"],
  },
  {
    name: "a scatter plot with endpoints one representable number apart",
    type: "scatter",
    x: ["1", "1.0000000000000002"],
    y: ["-1.0000000000000002", "-1"],
  },
])("renders distinct, compact ticks for $name", ({ type, x, y }) => {
  const spec = parseChart(`@chart(type=${type} path=data.csv x=x y=y bins=5)`);
  if (!spec || typeof spec === "string") throw new Error("Could not parse chart directive");
  const result = renderChart(spec, [["x", "y"], [x[0], y[0]], [x.at(-1)!, y.at(-1)!]], 1);
  if (typeof result === "string") throw new Error(result);
  const ticks = (anchor: string) => [...result.html.matchAll(
    new RegExp(`<text [^>]*font-size="11" text-anchor="${anchor}">([^<]+)</text>`, "g"),
  )].map(match => match[1]);
  expect(ticks("middle")).toEqual(x);
  expect(ticks("end")).toEqual(y);
});

function seriesCsv(count: number, lastName = `系列${count}`) {
  return ["x,y,group", ...Array.from({ length: count }, (_, i) => {
    const name = i === count - 1 ? lastName : `系列${i + 1}`;
    return `1,${i + 1},${name}\n2,${i + 2},${name}`;
  })].join("\n");
}

test.each(["scatter", "line", "bar"])("distinguishes up to nine %s series and keeps their legends inside the SVG", async (type) => {
  const { cookie } = await complete({}, config);
  const counts = [4, 5, 9];
  const longName = "追加の系列名<&>です";
  await db.DB.batch([
    ready(),
    note("series", counts.map(count =>
      `@chart(type=${type} path=series${count}.csv x=x y=y series=group height=240 note=注記)`).join("\n")),
    ...counts.map(count => csv(`notes/series${count}.csv`, seriesCsv(count, count === 9 ? longName : undefined))),
  ]);
  const response = await request("/doc/series", { headers: { Cookie: cookie } }, config);
  expect(response.status).toBe(200);
  assertSecurity(response);
  const html = await response.text();
  const charts = [...html.matchAll(/<svg [^>]*viewBox="0 0 (\d+) (\d+)"[^>]*>(.*?)<\/svg>/gs)];
  expect(charts).toHaveLength(counts.length);
  const patternIds = new Set<string>();
  for (const [index, [, width, height, svg]] of charts.entries()) {
    const count = counts[index];
    const labels = [...svg.matchAll(/<text x="(\d+)" y="(\d+)" font-size="11" text-anchor="start">([^<]+)<\/text>/g)];
    expect(labels.map((entry) => entry[3])).toEqual(Array.from({ length: count }, (_, i) =>
      i === 8 ? "追加の系列名&lt;&amp;&gt;です" : `系列${i + 1}`));
    for (const [, x, baseline] of labels) {
      expect(Number(x)).toBeLessThan(Number(width));
      expect(Number(baseline) + 11).toBeLessThan(Number(height) - 21);
    }
    expect(count === 9 ? Number(height) > 240 : Number(height) === 240).toBe(true);
    expect(count === 9 ? Number(width) > 720 : Number(width) === 720).toBe(true);

    if (type === "bar") {
      const bars = [...svg.matchAll(/<rect class="chart-bar" data-series="(\d+)"[^>]*\/>/g)];
      expect(bars).toHaveLength(count * 3);
      expect(bars.slice(-count).map((entry) => Number(entry[1]))).toEqual(Array.from({ length: count }, (_, i) => i));
      const patterns = [...svg.matchAll(/<pattern id="([^"]+)"[^>]*><path[^>]* d="([^"]+)"/g)];
      expect(patterns).toHaveLength(count - 4);
      expect(new Set(patterns.map((entry) => entry[2])).size).toBe(count - 4);
      for (const [, id] of patterns) {
        expect(patternIds.has(id)).toBe(false);
        patternIds.add(id);
        expect(bars.filter(([bar]) => bar.includes(`fill="url(#${id})"`))).toHaveLength(3);
      }
    } else {
      const markers = [...svg.matchAll(/<g class="chart-marker"[^>]*>(.*?)<\/g>/g)].map((entry) => entry[1]);
      const keys = markers.slice(-count);
      expect(new Set(keys).size).toBe(count);
      expect(markers.slice(0, -count)).toEqual(keys.flatMap(key => [key, key]));
      const lines = [...svg.matchAll(/<line class="chart-curve"[^>]*\/>/g)].map(([line]) =>
        /stroke-dasharray="([^"]+)"/.exec(line)?.[1] ?? "");
      expect(new Set(lines).size).toBe(count);
      if (type === "line") {
        const curves = [...svg.matchAll(/<polyline class="chart-curve"[^>]*\/>/g)].map(([curve]) =>
          /stroke-dasharray="([^"]+)"/.exec(curve)?.[1] ?? "");
        expect(curves).toEqual(lines);
      }
    }
  }
  expect(html).not.toMatch(/\sstyle=|追加の系列名<&>/);
});

test("reports charts whose series cannot fit and continues rendering the note", async () => {
  const { cookie } = await complete({}, config);
  await db.DB.batch([
    ready(),
    note("series-limits", [
      "@chart(type=scatter path=ten.csv x=x y=y series=group)",
      "@chart(type=line path=twenty.csv x=x y=y series=group)",
      "@chart(type=bar path=ten.csv x=x y=y series=group)",
      "@chart(type=bar path=nine.csv x=x y=y series=group width=320)",
      "@chart(type=scatter path=long.csv x=x y=y series=group)",
      "@chart(type=histogram path=ten.csv x=x)",
      "本文の続き",
    ].join("\n")),
    csv("notes/nine.csv", seriesCsv(9)),
    csv("notes/ten.csv", seriesCsv(10)),
    csv("notes/twenty.csv", seriesCsv(20)),
    csv("notes/long.csv", seriesCsv(1, "長".repeat(150))),
  ]);
  const response = await request("/doc/series-limits", { headers: { Cookie: cookie } }, config);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html.match(/<p>グラフに表示できる系列は 9 種類までです．<\/p>/g)).toHaveLength(3);
  expect(html).toContain("<p>棒の模様を見分けられるよう，グラフの幅を広げるか，項目や系列を減らしてください．</p>");
  expect(html).toContain("<p>凡例を表示できるよう，系列名を短くしてください．</p>");
  expect(html.match(/data-chart-type="[^"]+"/g)).toEqual(['data-chart-type="histogram"']);
  expect(html).toContain("<figcaption><strong>図 1</strong>");
  expect(html).toContain("<p>本文の続き</p>");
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

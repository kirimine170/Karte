import { escape } from "./layout";

const types = { scatter: "散布図", line: "折れ線グラフ", bar: "棒グラフ", histogram: "ヒストグラム" };
type ChartType = keyof typeof types;

export type ChartSpec = {
  type: ChartType;
  path: string;
  x: string;
  y: string;
  series: string;
  title: string;
  xLabel: string;
  yLabel: string;
  xUnit: string;
  yUnit: string;
  note: string;
  width: number;
  height: number;
  bins: number;
  id: string;
  caption: string;
  source: string;
};

function integer(value: string, fallback: number, min: number, max: number) {
  if (!value) return fallback;
  const n = /^[+-]?\d+$/.test(value) ? Number(value) : NaN;
  return n >= min && n <= max ? n : undefined;
}

export function parseChart(line: string): ChartSpec | string | undefined {
  const match = /^@chart\(((?:[^"')]|"[^"]*"|'[^']*')*)\)(.*)$/.exec(line);
  if (!match) return "@chart の書き方を確認してください．";
  if (match[2].trim()) return;
  const args = match[1].trim();
  const attrs = new Map<string, string>();
  const attr = /(\w+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"',]+))(?:\s*,\s*|\s+|$)/y;
  while (attr.lastIndex < args.length) {
    const value = attr.exec(args);
    if (!value) return "@chart の書き方を確認してください．";
    attrs.set(value[1], value[2] ?? value[3] ?? value[4]);
  }

  const get = (name: string) => attrs.get(name) ?? "";
  const type = get("type").trim().toLowerCase() || "scatter";
  if (!Object.hasOwn(types, type)) return "グラフの種類（type）を確認してください．";
  const path = get("path").trim();
  const x = get("x");
  const y = get("y");
  const series = get("series");
  if (!path) return "グラフに使う CSV のパス（path）を指定してください．";
  if (!x || (type !== "histogram" && !y)) return "グラフの軸に使う列（x，y）を指定してください．";
  if (type === "histogram" && series) return "ヒストグラムでは系列（series）を指定できません．";
  const id = get("id").trim();
  if (id && !/^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) return "グラフの ID（id）を確認してください．";
  const width = integer(get("width"), 720, 320, 2000);
  const height = integer(get("height"), 420, 240, 1600);
  const bins = integer(get("bins"), 10, 1, 100);
  if (width === undefined || height === undefined || bins === undefined) {
    return "グラフの幅（320〜2000），高さ（240〜1600），区間数（1〜100）を確認してください．";
  }
  return {
    type: type as ChartType, path, x, y, series, id, width, height, bins,
    title: get("title"), xLabel: get("xLabel"), yLabel: get("yLabel"), xUnit: get("xUnit"), yUnit: get("yUnit"),
    note: get("note"), caption: get("caption"), source: get("source"),
  };
}

interface Point { x: number; y: number }
interface Series { points: Point[]; categories: Set<number> }

function number(cell: string) {
  return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(cell) ? Number(cell) : NaN;
}

function readData(spec: ChartSpec, [head, ...rows]: string[][]) {
  if (!rows.length) return "CSV にグラフに使えるデータ行がありません．";
  const columns = new Map(head.map((name, i) => [name.trim(), i]));
  const xCol = columns.get(spec.x);
  const yCol = spec.type === "histogram" ? undefined : columns.get(spec.y);
  const seriesCol = spec.series ? columns.get(spec.series) : undefined;
  if (xCol === undefined || (spec.type !== "histogram" && yCol === undefined) ||
    (spec.series && seriesCol === undefined)) return "指定された列が CSV にありません．";

  const groups = new Map<string, Series>();
  const categories = new Map<string, number>();
  for (const [i, row] of rows.entries()) {
    const name = seriesCol === undefined ? "" : row[seriesCol].trim();
    if (seriesCol !== undefined && !name) return `CSV の ${i + 2} 行目に系列名がありません．`;
    let group = groups.get(name);
    if (!group) {
      group = { points: [], categories: new Set() };
      groups.set(name, group);
    }
    const xCell = row[xCol].trim();
    const y = yCol === undefined ? 0 : number(row[yCol].trim());
    let x: number;
    if (spec.type === "bar") {
      if (!xCell) return `CSV の ${i + 2} 行目に項目名がありません．`;
      x = categories.get(xCell) ?? categories.size;
      categories.set(xCell, x);
      if (group.categories.has(x)) return `CSV の ${i + 2} 行目で項目と系列の組み合わせが重複しています．`;
      group.categories.add(x);
    } else {
      x = number(xCell);
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return `CSV の ${i + 2} 行目に数値として読めない値があります．`;
    group.points.push({ x, y });
  }
  return { groups, categories: [...categories.keys()] };
}

type Range = [min: number, max: number];

function range(values: number[], includeZero = false): Range {
  const min = Math.min(...values);
  const max = Math.max(...values);
  if (min === max && (!includeZero || min === 0)) {
    const pad = min === 0 ? 1 : Math.max(Math.abs(min) * 0.1, Number.MIN_VALUE);
    return [min - pad, max + pad];
  }
  return includeZero ? [Math.min(0, min), Math.max(0, max)] : [min, max];
}

const coord = (n: number) => Number(n.toFixed(3));
const tick = (n: number) => String(Number(n.toPrecision(6)));
const fraction = (n: number, [min, max]: Range) => (n - min) / (max - min);

function label(value: string, x: number, y: number, size: number, attrs = 'text-anchor="middle"') {
  return `<text x="${coord(x)}" y="${coord(y)}" font-size="${size}" ${attrs}>${escape(value)}</text>`;
}

function line(kind: string, x1: number, y1: number, x2: number, y2: number, attrs = "") {
  return `<line class="${kind}" x1="${coord(x1)}" y1="${coord(y1)}" x2="${coord(x2)}" y2="${coord(y2)}"${attrs}/>`;
}

const markers = [
  '<circle r="3.5"/>', '<rect x="-3.5" y="-3.5" width="7" height="7"/>',
  '<path d="M 0 -4 L 4 3.5 L -4 3.5 Z"/>', '<path d="M 0 -4 L 4 0 L 0 4 L -4 0 Z"/>',
];
const dashes = ["", "8 4", "2 3", "10 3 2 3"];
const dash = (i: number) => i % 4 ? ` stroke-dasharray="${dashes[i % 4]}"` : "";
const marker = (x: number, y: number, i: number) =>
  `<g class="chart-marker" transform="translate(${coord(x)} ${coord(y)})">${markers[i % 4]}</g>`;

function bar(x: number, y: number, zero: number, width: number, series: number) {
  return `<rect class="chart-bar" data-series="${series % 4}" x="${coord(x)}" y="${coord(Math.min(y, zero))}" width="${coord(width)}" height="${coord(Math.abs(y - zero))}"/>`;
}

function axisLabel(label: string, unit: string) {
  return unit ? `${label} (${unit})` : label;
}

export function renderChart(spec: ChartSpec, rows: string[][], figure: number) {
  const data = readData(spec, rows);
  if (typeof data === "string") return data;
  const { groups, categories } = data;
  const values = [...groups.values()].flatMap(group => group.points);
  const histogram = spec.type === "histogram";
  const categorical = spec.type === "bar";
  const counts = Array<number>(histogram ? spec.bins : 0).fill(0);
  const xRange: Range = categorical ? [0, categories.length] : range(values.map(p => p.x));
  if (!Number.isFinite(xRange[1] - xRange[0])) return "グラフに使う数値の範囲が広すぎます．";
  if (histogram) {
    for (const { x } of values) counts[Math.min(spec.bins - 1, Math.floor(fraction(x, xRange) * spec.bins))]++;
  }
  const yRange: Range = histogram ? [0, Math.max(...counts)] : range(values.map(p => p.y), categorical);
  if (!Number.isFinite(yRange[1] - yRange[0])) return "グラフに使う数値の範囲が広すぎます．";

  const { width, height } = spec;
  const left = 72;
  const top = 52;
  const right = width - (spec.series ? 150 : 32);
  const bottom = height - (spec.note ? 82 : 66);
  const w = right - left;
  const h = bottom - top;
  const scaleX = (value: number) => left + fraction(value, xRange) * w;
  const scaleY = (value: number) => bottom - fraction(value, yRange) * h;

  const svg: string[] = [];
  if (spec.title) svg.push(label(spec.title, width / 2, 26, 18, 'text-anchor="middle" font-weight="600"'));
  for (let i = 0; i <= 5; i++) {
    const ratio = i / 5;
    const y = bottom - ratio * h;
    svg.push(line("chart-grid", left, y, right, y),
      label(tick(yRange[0] + ratio * (yRange[1] - yRange[0])), left - 8, y + 4, 11, 'text-anchor="end"'));
    if (!categorical) {
      const x = left + ratio * w;
      svg.push(line("chart-grid", x, top, x, bottom),
        label(tick(xRange[0] + ratio * (xRange[1] - xRange[0])), x, bottom + 18, 11));
    }
  }
  categories.forEach((name, i) => svg.push(label(name, scaleX(i + 0.5), bottom + 18, 11)));
  const center = coord(top + h / 2);
  svg.push(line("chart-axis", left, top, left, bottom), line("chart-axis", left, bottom, right, bottom),
    label(axisLabel(spec.xLabel || spec.x, spec.xUnit), left + w / 2, bottom + 44, 12),
    label(axisLabel(spec.yLabel || spec.y || "件数", spec.yUnit), 18, center, 12,
      `text-anchor="middle" transform="rotate(-90 18 ${center})"`));

  const categoryWidth = w / Math.max(categories.length, 1);
  const barWidth = categoryWidth * 0.72 / groups.size;
  const binWidth = w / spec.bins;
  counts.forEach((count, i) => svg.push(bar(left + i * binWidth, scaleY(count), bottom, binWidth, 2)));
  let i = 0;
  for (const group of groups.values()) {
    const { points } = group;
    if (categorical) {
      for (const { x, y } of points) svg.push(bar(scaleX(x) + categoryWidth * 0.14 + i * barWidth,
        scaleY(y), scaleY(0), barWidth, i));
    } else if (!histogram) {
      if (spec.type === "line") {
        points.sort((a, b) => a.x - b.x);
        const coords = points.map(p => `${coord(scaleX(p.x))},${coord(scaleY(p.y))}`).join(" ");
        svg.push(`<polyline class="chart-curve" points="${coords}"${dash(i)}/>`);
      }
      for (const { x, y } of points) svg.push(marker(scaleX(x), scaleY(y), i));
    }
    i++;
  }

  if (spec.series) {
    const x = right + 20;
    [...groups.keys()].forEach((name, i) => {
      const y = top + 8 + 22 * i;
      if (categorical) svg.push(bar(x, y - 4, y + 4, 24, i));
      else svg.push(line("chart-curve", x, y, x + 24, y, dash(i)), marker(x + 12, y, i));
      svg.push(label(name, x + 32, y + 4, 11, 'text-anchor="start"'));
    });
  }
  if (spec.note) svg.push(label(spec.note, width / 2, height - 10, 11));
  const name = escape(spec.title || types[spec.type]);
  const id = spec.id ? ` id="${escape(spec.id)}"` : "";
  const source = spec.source ? `<span class="chart-source">出典：${escape(spec.source)}</span>` : "";
  const caption = spec.caption ? ` ${escape(spec.caption)}` : "";
  return { html: `<figure class="karte-chart-figure"${id}>
<div class="karte-chart" data-chart-type="${spec.type}"><svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${name}" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}"><title>${name}</title>${svg.join("")}</svg></div>
<figcaption><strong>図 ${figure}</strong>${caption}${source}</figcaption></figure>\n` };
}
